#!/usr/bin/env python3
"""
WebGL 2 / GLSL ES 3.00 Static Gate & Real GPU Compiler (`glsl_check.py`).

Validates standalone `.glsl` / `.vert` / `.frag` files, host `.html` / `.js` / `.ts` files,
and fenced code blocks inside `.md` documentation.

Enforced Rules:
1. Duplicate `#version` error when paired with `glslVersion: THREE.GLSL3` (or `GLSL3`).
2. Non-uniform control-flow `dFdx` / `dFdy` / `fwidth`, implicit-LOD `texture()`, loop
   `break`/`continue`/`return` + `texture()`, and `sampler2DShadow` after early-exit / branch.
3. `sampler2DShadow` declared without `precision highp sampler2DShadow;` -> ERROR.
4. Unfiltered `step()` on `fract()`/`mod()` -> WARN; inverted literal `smoothstep` -> ERROR;
   suspicious non-literal `smoothstep` bounds -> WARN.
5. Three.js host checks: built-in matrices/cameraPosition inside `RawShaderMaterial.uniforms`
   -> ERROR; `side: undefined` (or ternary `: undefined`) -> ERROR; `TextureLoader().load()`
   without `.colorSpace` -> WARN.
6. Markdown `.md` support: extracts only ```glsl and ```js/ts fenced blocks (never prose) and
   deduplicates file paths.
7. Real shader compilation via `glslangValidator` OR headless Chrome/Edge WebGL 2 +
   `WEBGL_debug_shaders` over localhost CDP (never silently passes when no compiler exists).
8. Deduplicated `sin()`-hash detection, WebGL 1 token rejection, and delimiter balance.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import pathlib
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Set, Tuple

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
RES_GLSL_DIR = SKILL_DIR / "resources" / "glsl"

THREE_BUILTIN_UNIFORMS = {
    "modelMatrix",
    "viewMatrix",
    "projectionMatrix",
    "modelViewMatrix",
    "normalMatrix",
    "cameraPosition",
}

PURE_UNIFORM_FUNCS = {
    "abs", "sign", "floor", "ceil", "fract", "mod", "min", "max", "clamp", "mix", "step",
    "smoothstep", "length", "distance", "dot", "cross", "normalize", "sin", "cos", "tan",
    "asin", "acos", "atan", "pow", "exp", "exp2", "log", "log2", "sqrt", "float", "int",
    "uint", "bool", "vec2", "vec3", "vec4", "ivec2", "ivec3", "ivec4", "uvec2", "uvec3",
    "uvec4", "bvec2", "bvec3", "bvec4", "any", "all", "lessThan", "greaterThan",
    "lessThanEqual", "greaterThanEqual", "equal", "notEqual", "not",
}


@dataclass
class Issue:
    severity: str  # "ERROR" | "WARN"
    location: str
    line: int
    message: str

    def format(self) -> str:
        loc = f"{self.location}:{self.line}" if self.line > 0 else self.location
        return f"{self.severity:5s} {loc}: {self.message}"


def strip_comments_keep_lines(src: str) -> str:
    def _repl(m: re.Match[str]) -> str:
        text = m.group(0)
        return "".join("\n" if ch == "\n" else " " for ch in text)

    return re.sub(r"/\*.*?\*/|//[^\n]*", _repl, src, flags=re.S)


def strip_js_comments_keep_lines(src: str) -> str:
    """Mask JS `//` and `/* */` comments outside backtick template literals while preserving newlines."""
    out: List[str] = []
    i, n = 0, len(src)
    in_tpl = False
    in_str: Optional[str] = None
    while i < n:
        ch = src[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        if in_tpl:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if ch == "`":
                in_tpl = False
            i += 1
            continue
        if ch in ("'", '"'):
            in_str = ch
            out.append(ch)
            i += 1
            continue
        if ch == "`":
            in_tpl = True
            out.append(ch)
            i += 1
            continue
        if src.startswith("//", i):
            nl = src.find("\n", i)
            end = n if nl < 0 else nl
            out.append(" " * (end - i))
            i = end
            continue
        if src.startswith("/*", i):
            end_c = src.find("*/", i + 2)
            end = n if end_c < 0 else end_c + 2
            out.append("".join("\n" if c == "\n" else " " for c in src[i:end]))
            i = end
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def line_of_offset(src: str, offset: int) -> int:
    return src.count("\n", 0, max(0, offset)) + 1


def find_matching_delim(src: str, open_pos: int, open_ch: str = "{", close_ch: str = "}") -> int:
    depth = 0
    i, n = open_pos, len(src)
    while i < n:
        ch = src[i]
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return n - 1


def check_balanced_delimiters(code_no_comments: str, where: str) -> List[Issue]:
    issues: List[Issue] = []
    pairs = {"{": "}", "(": ")", "[": "]"}
    closing = {"}": "{", ")": "(", "]": "["}
    stack: List[Tuple[str, int]] = []

    for idx, ch in enumerate(code_no_comments):
        if ch in pairs:
            stack.append((ch, line_of_offset(code_no_comments, idx)))
        elif ch in closing:
            expected_open = closing[ch]
            ln = line_of_offset(code_no_comments, idx)
            if not stack:
                issues.append(Issue("ERROR", where, ln, f"Unmatched closing `{ch}`."))
            elif stack[-1][0] != expected_open:
                top_ch, top_ln = stack.pop()
                issues.append(Issue("ERROR", where, ln, f"Mismatched `{ch}` (opened `{top_ch}` at line {top_ln})."))
            else:
                stack.pop()

    for open_ch, open_ln in stack:
        issues.append(Issue("ERROR", where, open_ln, f"Unclosed `{open_ch}`."))

    pp_stack: List[Tuple[str, int]] = []
    for ln_idx, line in enumerate(code_no_comments.splitlines(), start=1):
        m = re.match(r"^\s*#\s*(if|ifdef|ifndef|endif)\b", line)
        if not m:
            continue
        kw = m.group(1)
        if kw in ("if", "ifdef", "ifndef"):
            pp_stack.append((f"#{kw}", ln_idx))
        elif kw == "endif":
            if not pp_stack:
                issues.append(Issue("ERROR", where, ln_idx, "Unmatched `#endif`."))
            else:
                pp_stack.pop()
    for pp_kw, pp_ln in pp_stack:
        issues.append(Issue("ERROR", where, pp_ln, f"Unclosed `{pp_kw}` directive."))

    return issues


def detect_shader_stage(code_no_comments: str, filename_hint: str) -> str:
    lower_name = filename_hint.lower()
    if lower_name.endswith((".vert", ".vs", ".vsh")) or "vertexshader" in lower_name:
        return "vert"
    if lower_name.endswith((".frag", ".fs", ".fsh")) or "fragmentshader" in lower_name:
        return "frag"
    if re.search(r"\bgl_Position\b|\bgl_VertexID\b|\bgl_InstanceID\b", code_no_comments):
        return "vert"
    return "frag"


def parse_uniforms_and_samplers(clean: str) -> Tuple[Set[str], Set[str], Set[str]]:
    """Return `(uniform_or_const_names, regular_samplers, shadow_samplers)`."""
    uniforms: Set[str] = set()
    reg_samplers: Set[str] = set()
    shadow_samplers: Set[str] = set()

    for m in re.finditer(r"^\s*#\s*define\s+([A-Za-z_]\w*)", clean, re.M):
        uniforms.add(m.group(1))

    decl_re = re.compile(
        r"\b(uniform|const)\s+(?:(?:highp|mediump|lowp)\s+)?([A-Za-z_]\w*)\s+([^;]+);"
    )
    for m in decl_re.finditer(clean):
        qual, typ, names_part = m.group(1), m.group(2), m.group(3)
        # Strip initializer `= ...` carefully at depth 0
        depth = 0
        cur: List[str] = []
        parts: List[str] = []
        for ch in names_part:
            if ch in "([":
                depth += 1
            elif ch in ")]":
                depth = max(0, depth - 1)
            if ch == "," and depth == 0:
                parts.append("".join(cur))
                cur = []
            else:
                cur.append(ch)
        if cur:
            parts.append("".join(cur))

        for raw_item in parts:
            lhs = raw_item.split("=", 1)[0].strip()
            m_id = re.match(r"^([A-Za-z_]\w*)", lhs)
            if not m_id:
                continue
            ident = m_id.group(1)
            uniforms.add(ident)
            if "Shadow" in typ:
                shadow_samplers.add(ident)
            elif typ.startswith(("sampler", "isampler", "usampler")):
                reg_samplers.add(ident)

    # Also catch function-parameter samplers (`sampler2D t`, `sampler2DShadow uSh`)
    for m in re.finditer(r"\b(sampler\w+)\s+([A-Za-z_]\w*)", clean):
        typ, ident = m.group(1), m.group(2)
        if "Shadow" in typ:
            shadow_samplers.add(ident)
        else:
            reg_samplers.add(ident)

    return uniforms, reg_samplers, shadow_samplers


def is_uniform_condition(expr: str, uniform_names: Set[str], loop_vars: Set[str]) -> bool:
    """True when `expr` only depends on uniforms, constants, macros, or bounded loop counters."""
    # Remove swizzles `.xyz` / `.r` so field names aren't mistaken for variables
    no_swizzle = re.sub(r"\.[A-Za-z_]\w*", "", expr)
    idents = re.findall(r"\b[A-Za-z_]\w*\b", no_swizzle)
    if not idents:
        return True
    allowed = uniform_names | loop_vars | PURE_UNIFORM_FUNCS | {"true", "false"}
    return all(tok in allowed for tok in idents)


def check_control_flow_derivatives(
    clean: str,
    where: str,
    stage: str,
    uniform_names: Set[str],
    reg_samplers: Set[str],
    shadow_samplers: Set[str],
) -> List[Issue]:
    if stage != "frag":
        return []
    issues: List[Issue] = []
    seen_lines: Set[Tuple[int, str]] = set()

    def add_warn(offset: int, tag: str, msg: str) -> None:
        ln = line_of_offset(clean, offset)
        if (ln, tag) not in seen_lines:
            seen_lines.add((ln, tag))
            issues.append(Issue("WARN", where, ln, msg))

    # Find helper functions that internally sample shadow maps or derivatives so ternary/branch calls to them are caught too
    fn_re = re.compile(r"\b(?:(?:highp|mediump|lowp)\s+)?[A-Za-z_]\w*\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{")
    shadow_helper_fns: Set[str] = set()
    deriv_helper_fns: Set[str] = set()
    fn_spans: List[Tuple[str, int, int]] = []

    pos = 0
    while True:
        m = fn_re.search(clean, pos)
        if not m:
            break
        fname = m.group(1)
        if fname in ("if", "for", "while", "switch"):
            pos = m.end()
            continue
        brace_open = m.end() - 1
        brace_close = find_matching_delim(clean, brace_open, "{", "}")
        body = clean[brace_open + 1:brace_close]
        fn_spans.append((fname, brace_open + 1, brace_close))
        for sh_s in shadow_samplers:
            if re.search(rf"\btexture(?:Proj|Lod|Grad)?\s*\(\s*{re.escape(sh_s)}\b", body):
                shadow_helper_fns.add(fname)
        if re.search(r"\b(?:dFdx|dFdy|fwidth)\s*\(", body):
            deriv_helper_fns.add(fname)
        pos = brace_close + 1

    # Propagate helper taint 1 level (e.g. `sampleVogelShadow6` calling `texture(uSh, ...)`)
    for fname, b0, b1 in fn_spans:
        body = clean[b0:b1]
        for sh_fn in list(shadow_helper_fns):
            if re.search(rf"\b{re.escape(sh_fn)}\s*\(", body):
                shadow_helper_fns.add(fname)

    def scan_region(
        start: int,
        end: int,
        in_nonuniform_branch: bool,
        in_divergent_loop: bool,
        loop_vars: Set[str],
        after_early_exit: List[bool],
    ) -> None:
        i = start
        last_if_was_nonuniform = False
        while i < end:
            # Skip whitespace
            if clean[i].isspace():
                i += 1
                continue

            # Match `if (...)`
            m_if = re.match(r"if\s*\(", clean[i:])
            if m_if:
                cond_open = i + m_if.end() - 1
                cond_close = find_matching_delim(clean, cond_open, "(", ")")
                cond_str = clean[cond_open + 1:cond_close]
                # Check expressions inside condition itself
                scan_expr(cond_open + 1, cond_close, in_nonuniform_branch, in_divergent_loop, loop_vars, after_early_exit[0])
                cond_nonuni = in_nonuniform_branch or not is_uniform_condition(cond_str, uniform_names, loop_vars)
                last_if_was_nonuniform = cond_nonuni

                # Locate body (`{...}` or single `;` statement)
                j = cond_close + 1
                while j < end and clean[j].isspace():
                    j += 1
                if j < end and clean[j] == "{":
                    b_close = find_matching_delim(clean, j, "{", "}")
                    local_exit = [after_early_exit[0]]
                    scan_region(j + 1, b_close, cond_nonuni, in_divergent_loop, loop_vars, local_exit)
                    if cond_nonuni and re.search(r"\b(?:return|discard)\b", clean[j + 1:b_close]):
                        after_early_exit[0] = True
                    i = b_close + 1
                else:
                    semi = clean.find(";", j, end)
                    stmt_end = end if semi < 0 else semi + 1
                    scan_expr(j, stmt_end, cond_nonuni, in_divergent_loop, loop_vars, after_early_exit[0])
                    if cond_nonuni and re.search(r"\b(?:return|discard)\b", clean[j:stmt_end]):
                        after_early_exit[0] = True
                    i = stmt_end
                continue

            # Match `else if` or `else`
            m_else = re.match(r"else\b", clean[i:])
            if m_else:
                j = i + m_else.end()
                while j < end and clean[j].isspace():
                    j += 1
                if clean.startswith("if", j) and (j + 2 == end or not (clean[j + 2].isalnum() or clean[j + 2] == "_")):
                    # Let `if` handler run while propagating `last_if_was_nonuniform`
                    in_else_nonuni = in_nonuniform_branch or last_if_was_nonuniform
                    m_elif = re.match(r"if\s*\(", clean[j:])
                    if m_elif:
                        cond_open = j + m_elif.end() - 1
                        cond_close = find_matching_delim(clean, cond_open, "(", ")")
                        cond_str = clean[cond_open + 1:cond_close]
                        scan_expr(cond_open + 1, cond_close, in_else_nonuni, in_divergent_loop, loop_vars, after_early_exit[0])
                        cond_nonuni = in_else_nonuni or not is_uniform_condition(cond_str, uniform_names, loop_vars)
                        last_if_was_nonuniform = cond_nonuni
                        k = cond_close + 1
                        while k < end and clean[k].isspace():
                            k += 1
                        if k < end and clean[k] == "{":
                            b_close = find_matching_delim(clean, k, "{", "}")
                            scan_region(k + 1, b_close, cond_nonuni, in_divergent_loop, loop_vars, [after_early_exit[0]])
                            if cond_nonuni and re.search(r"\b(?:return|discard)\b", clean[k + 1:b_close]):
                                after_early_exit[0] = True
                            i = b_close + 1
                        else:
                            semi = clean.find(";", k, end)
                            stmt_end = end if semi < 0 else semi + 1
                            scan_expr(k, stmt_end, cond_nonuni, in_divergent_loop, loop_vars, after_early_exit[0])
                            i = stmt_end
                        continue
                elif j < end and clean[j] == "{":
                    b_close = find_matching_delim(clean, j, "{", "}")
                    else_nonuni = in_nonuniform_branch or last_if_was_nonuniform
                    scan_region(j + 1, b_close, else_nonuni, in_divergent_loop, loop_vars, [after_early_exit[0]])
                    i = b_close + 1
                    last_if_was_nonuniform = False
                    continue
                else:
                    semi = clean.find(";", j, end)
                    stmt_end = end if semi < 0 else semi + 1
                    else_nonuni = in_nonuniform_branch or last_if_was_nonuniform
                    scan_expr(j, stmt_end, else_nonuni, in_divergent_loop, loop_vars, after_early_exit[0])
                    i = stmt_end
                    last_if_was_nonuniform = False
                    continue

            # Match `for (...)` or `while (...)`
            m_loop = re.match(r"(for|while)\s*\(", clean[i:])
            if m_loop:
                hdr_open = i + m_loop.end() - 1
                hdr_close = find_matching_delim(clean, hdr_open, "(", ")")
                hdr_str = clean[hdr_open + 1:hdr_close]
                new_loop_vars = set(loop_vars)
                for mv in re.finditer(r"\b(?:int|uint|float)\s+([A-Za-z_]\w*)", hdr_str):
                    new_loop_vars.add(mv.group(1))

                j = hdr_close + 1
                while j < end and clean[j].isspace():
                    j += 1
                if j < end and clean[j] == "{":
                    b_close = find_matching_delim(clean, j, "{", "}")
                    loop_body = clean[j + 1:b_close]
                    has_div_jump = bool(re.search(r"\b(?:break|continue|return|discard)\b", loop_body))
                    scan_region(
                        j + 1,
                        b_close,
                        in_nonuniform_branch,
                        in_divergent_loop or has_div_jump,
                        new_loop_vars,
                        [after_early_exit[0]],
                    )
                    i = b_close + 1
                else:
                    semi = clean.find(";", j, end)
                    stmt_end = end if semi < 0 else semi + 1
                    has_div_jump = bool(re.search(r"\b(?:break|continue|return|discard)\b", clean[j:stmt_end]))
                    scan_expr(j, stmt_end, in_nonuniform_branch, in_divergent_loop or has_div_jump, new_loop_vars, after_early_exit[0])
                    i = stmt_end
                last_if_was_nonuniform = False
                continue

            # Nested block `{ ... }`
            if clean[i] == "{":
                b_close = find_matching_delim(clean, i, "{", "}")
                scan_region(i + 1, b_close, in_nonuniform_branch, in_divergent_loop, loop_vars, after_early_exit)
                i = b_close + 1
                last_if_was_nonuniform = False
                continue

            # Ordinary statement up to `;`
            semi = clean.find(";", i, end)
            stmt_end = end if semi < 0 else semi + 1
            scan_expr(i, stmt_end, in_nonuniform_branch, in_divergent_loop, loop_vars, after_early_exit[0])
            i = stmt_end
            last_if_was_nonuniform = False

    def scan_expr(
        s0: int,
        s1: int,
        in_nonuniform_branch: bool,
        in_divergent_loop: bool,
        loop_vars: Set[str],
        is_after_early_exit: bool,
    ) -> None:
        seg = clean[s0:s1]

        # Check ternary `cond ? a : b` inside statement
        q_pos = seg.find("?")
        ternary_nonuni = False
        if q_pos > 0:
            # Extract condition after `=` or `(` up to `?`
            lhs_part = seg[:q_pos]
            for sep in ("=", "return", ","):
                if sep in lhs_part:
                    lhs_part = lhs_part.rsplit(sep, 1)[-1]
            if not is_uniform_condition(lhs_part, uniform_names, loop_vars):
                ternary_nonuni = True

        nonuni_here = in_nonuniform_branch or ternary_nonuni

        # 2a. Explicit screen-space derivatives (`dFdx`, `dFdy`, `fwidth`)
        for m in re.finditer(r"\b(dFdx|dFdy|fwidth)\s*\(", seg):
            fn = m.group(1)
            off = s0 + m.start()
            if nonuni_here or in_divergent_loop or is_after_early_exit:
                add_warn(
                    off,
                    f"deriv:{fn}",
                    f"`{fn}()` inside non-uniform control flow / divergent loop / after early exit produces undefined 2x2 quad derivatives in GLSL ES 3.00; hoist derivatives to top of `main()`.",
                )

        # Helper function that computes derivatives inside ternary/branch
        if nonuni_here or in_divergent_loop or is_after_early_exit:
            for dfn in deriv_helper_fns:
                for m in re.finditer(rf"\b{re.escape(dfn)}\s*\(", seg):
                    add_warn(
                        s0 + m.start(),
                        f"derivfn:{dfn}",
                        f"Helper `{dfn}()` uses screen-space derivatives inside non-uniform control flow; hoist derivatives before branching.",
                    )

        # 2b. Implicit-LOD `texture(regSampler, ...)` inside non-uniform branch or divergent loop
        for m in re.finditer(r"\btexture\s*\(\s*([A-Za-z_]\w*)\s*,", seg):
            samp = m.group(1)
            off = s0 + m.start()
            if samp in shadow_samplers:
                if nonuni_here or in_divergent_loop or is_after_early_exit:
                    add_warn(
                        off,
                        f"shadow:{samp}",
                        f"`sampler2DShadow` lookup `texture({samp}, ...)` inside non-uniform branch or after early return/discard; evaluate shadow unconditionally and blend with `mix()`.",
                    )
            elif samp in reg_samplers or samp not in shadow_samplers:
                if nonuni_here or in_divergent_loop or is_after_early_exit:
                    add_warn(
                        off,
                        f"texlod:{samp}",
                        f"Implicit-LOD `texture({samp}, ...)` inside non-uniform control flow or divergent `break`/`continue` loop; use `textureLod({samp}, ..., 0.0)` or hoisted `textureGrad()`.",
                    )

        # 2c. Calling shadow helper inside non-uniform branch or ternary
        if nonuni_here or is_after_early_exit:
            for sfn in shadow_helper_fns:
                for m in re.finditer(rf"\b{re.escape(sfn)}\s*\(", seg):
                    add_warn(
                        s0 + m.start(),
                        f"shadowfn:{sfn}",
                        f"Shadow helper `{sfn}()` called inside non-uniform branch/ternary (`? :`); compute shadow unconditionally and attenuate with `mix()`.",
                    )

    for _fname, b0, b1 in fn_spans:
        # Propagate local variables initialized solely from uniforms/constants and never mutated to non-uniform values
        body_slice = clean[b0:b1]
        local_uniforms = set(uniform_names)
        for _pass in range(2):
            for m_loc in re.finditer(
                r"\b(?:const\s+)?(?:highp\s+|mediump\s+|lowp\s+)?(?:int|uint|float|bool|vec[234]|ivec[234])\s+([A-Za-z_]\w*)\s*=\s*([^;]+);",
                body_slice,
            ):
                var_name, rhs = m_loc.group(1), m_loc.group(2)
                # Ensure `var_name` is not reassigned elsewhere in the function (ignore `==` / `!=`)
                if len(re.findall(rf"\b{re.escape(var_name)}\s*(?:[+\-*/]?=(?!=)|\+\+|--)", body_slice)) == 1:
                    if is_uniform_condition(rhs, local_uniforms, set()):
                        local_uniforms.add(var_name)
        uniform_names_fn = local_uniforms
        orig_uniforms = uniform_names
        uniform_names = uniform_names_fn
        scan_region(b0, b1, False, False, set(), [False])
        uniform_names = orig_uniforms

    return issues


def validate_glsl_snippet(
    src: str,
    where: str,
    is_defs_only: bool = False,
) -> List[Issue]:
    issues: List[Issue] = []
    clean = strip_comments_keep_lines(src)
    stage = detect_shader_stage(clean, where)

    # 1. Balanced delimiters & preprocessor directives
    issues.extend(check_balanced_delimiters(clean, where))

    # 2. WebGL 1 leftovers & deduplicated sin-hash check (Rule 8)
    webgl1_rules: List[Tuple[re.Pattern[str], str, str]] = [
        (re.compile(r"\bvarying\b"), "ERROR", "`varying` is WebGL 1; use `out` (vertex) / `in` (fragment) in GLSL ES 3.00."),
        (re.compile(r"\battribute\b"), "ERROR", "`attribute` is WebGL 1; use `in` in GLSL ES 3.00 vertex shaders."),
        (re.compile(r"\bgl_FragColor\b"), "ERROR", "`gl_FragColor` is WebGL 1; declare `out vec4 fragColor;` in GLSL ES 3.00."),
        (re.compile(r"\bgl_FragData\b"), "ERROR", "`gl_FragData` is WebGL 1; use `layout(location = N) out vec4 ...`."),
        (
            re.compile(r"\b(?:texture2D|textureCube|texture2DProj|texture2DLodEXT|textureCubeLodEXT|texture2DGradEXT)\s*\("),
            "ERROR",
            "WebGL 1 texture lookup; use `texture()`, `textureLod()`, `textureGrad()`, or `textureProj()` in GLSL ES 3.00.",
        ),
        (
            re.compile(r"\bvoid\s+mainImage\s*\("),
            "ERROR",
            "Shadertoy `mainImage()` leftover; WebGL 2 shaders must define `void main()`.",
        ),
        (
            re.compile(r"#\s*extension\s+GL_(?:OES_standard_derivatives|EXT_shader_texture_lod)\b"),
            "WARN",
            "WebGL 1 derivative/LOD `#extension` is redundant in GLSL ES 3.00.",
        ),
    ]
    for regex, sev, msg in webgl1_rules:
        for m in regex.finditer(clean):
            issues.append(Issue(sev, where, line_of_offset(clean, m.start()), msg))

    # Rule 8: sin-hash deduplicated per line
    sin_hash_re = re.compile(
        r"\bfract\s*\(\s*[-+]?\s*(?:[\d.]+(?:[eE][-+]?\d+)?\s*\*\s*)?sin\s*\("
        r"|\bsin\s*\([^;\n]*\)\s*\*\s*43758"
        r"|43758\.5453"
    )
    sin_lines: Set[int] = set()
    for m in sin_hash_re.finditer(clean):
        ln = line_of_offset(clean, m.start())
        if ln not in sin_lines:
            sin_lines.add(ln)
            issues.append(
                Issue(
                    "ERROR",
                    where,
                    ln,
                    "GPU-divergent `sin()` hash detected; use integer `pcgHash`/`pcg3d`/`hash12` or `hashH12` from `resources/glsl/hash.glsl`.",
                )
            )

    # Rule 3: sampler2DShadow without precision declaration
    if re.search(r"\bsampler2DShadow\b", clean) and not is_defs_only:
        if not re.search(r"\bprecision\s+(?:highp|mediump|lowp)\s+sampler2DShadow\s*;", clean):
            m_sh = re.search(r"\bsampler2DShadow\b", clean)
            ln = line_of_offset(clean, m_sh.start()) if m_sh else 1
            issues.append(
                Issue(
                    "ERROR",
                    where,
                    ln,
                    "`sampler2DShadow` has no default precision in GLSL ES 3.00; add `precision highp sampler2DShadow;`.",
                )
            )

    # Rule 4a: Unfiltered `step()` on `fract()` or `mod()` (fragment shaders only; vertex shaders have no fwidth)
    if stage == "frag":
        for m in re.finditer(r"\bstep\s*\(([^;\n]+)\)", clean):
            args_text = m.group(1)
            if re.search(r"\b(?:fract|mod)\s*\(", args_text):
                issues.append(
                    Issue(
                        "WARN",
                        where,
                        line_of_offset(clean, m.start()),
                        "Unfiltered `step()` on periodic `fract()`/`mod()` causes severe aliasing shimmer; integrate/filter with `fwidth()`.",
                    )
                )

    # Rule 4b: Inverted literal smoothstep bounds (T9) & suspicious non-literal smoothstep bounds (T8)
    num_only_re = re.compile(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$")
    for m in re.finditer(r"\bsmoothstep\s*\(", clean):
        open_p = m.end() - 1
        close_p = find_matching_delim(clean, open_p, "(", ")")
        inner = clean[open_p + 1:close_p]
        # Split top-level 3 arguments
        args: List[str] = []
        cur: List[str] = []
        depth = 0
        for ch in inner:
            if ch in "([":
                depth += 1
            elif ch in ")]":
                depth = max(0, depth - 1)
            if ch == "," and depth == 0:
                args.append("".join(cur).strip())
                cur = []
            else:
                cur.append(ch)
        if cur:
            args.append("".join(cur).strip())
        if len(args) != 3:
            continue
        a0, a1, a2 = args
        ln = line_of_offset(clean, m.start())
        if num_only_re.match(a0) and num_only_re.match(a1):
            if float(a0) >= float(a1):
                issues.append(
                    Issue(
                        "ERROR",
                        where,
                        ln,
                        f"`smoothstep({a0}, {a1}, ...)` has `edge0 >= edge1` (undefined behavior in GLSL ES 3.00).",
                    )
                )
        elif num_only_re.match(a2) and (not num_only_re.match(a0) or not num_only_re.match(a1)):
            # Classic T8 bug: `smoothstep(uv.y, 0.0, 1.0)` where constant `x` was put in 3rd slot or `uv.y >= 0.0` inverts bounds
            issues.append(
                Issue(
                    "WARN",
                    where,
                    ln,
                    f"Suspicious `smoothstep({a0}, {a1}, {a2})`: 3rd arg `x` is constant `{a2}` while edge bounds are dynamic (possible inverted bounds or swapped arguments).",
                )
            )

    # Loop bounds
    for m in re.finditer(r"\bfor\s*\(([^;]*);([^;]*);([^)]*)\)", clean):
        cond = m.group(2).strip()
        step = m.group(3).strip()
        ln = line_of_offset(clean, m.start())
        if not cond or not re.search(r"(?:<=|>=|<|>|!=)", cond):
            issues.append(Issue("ERROR", where, ln, f"Unbounded `for` loop condition `{cond}`."))
        if not step:
            issues.append(Issue("WARN", where, ln, "`for` loop has an empty step expression; verify termination."))

    for m in re.finditer(r"\bwhile\s*\(", clean):
        issues.append(
            Issue(
                "WARN",
                where,
                line_of_offset(clean, m.start()),
                "`while` loop detected; prefer constant-bounded `for` loops to avoid GPU TDR hangs.",
            )
        )

    # Rule 2: Control-flow derivatives, implicit-LOD `texture()`, and `sampler2DShadow`
    uniform_names, reg_samplers, shadow_samplers = parse_uniforms_and_samplers(clean)
    issues.extend(
        check_control_flow_derivatives(clean, where, stage, uniform_names, reg_samplers, shadow_samplers)
    )

    # Standalone `#version 300 es` fragment float precision check
    if not is_defs_only:
        has_version_300 = bool(re.search(r"^\s*#\s*version\s+300\s+es\b", clean, re.M))
        has_float_prec = bool(re.search(r"\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;", clean))
        if has_version_300 and stage == "frag" and not has_float_prec:
            issues.append(
                Issue(
                    "ERROR",
                    where,
                    1,
                    "Fragment shader has `#version 300 es` without `precision highp float;`.",
                )
            )

    return issues


GLSL_HINT_RE = re.compile(
    r"(?:#\s*version\s+300\s+es|\bvoid\s+main\s*\(|\bvoid\s+mainImage\s*\(|\bgl_Position\b|\bsampler2D(?:Shadow)?\b|\bprecision\s+(?:highp|mediump)\s+float\s*;)"
)


def inspect_js_host_code(
    js_src: str,
    where_prefix: str,
    base_line: int = 1,
) -> Tuple[List[Issue], List[Tuple[str, str, str, bool]]]:
    """
    Validate Three.js host rules (Rule 1 duplicate `#version` + `GLSL3`, Rule 5 built-in uniforms / `side: undefined` /
    `TextureLoader` colorSpace) AND extract resolved inline GLSL shader units `(label, code, stage_hint, can_gpu_compile)`.
    """
    issues: List[Issue] = []
    clean_js = strip_js_comments_keep_lines(js_src)

    # Collect top-level `const/let/var NAME = \`...\`` string constants so `${NAME}` & `vertexShader: NAME` resolve!
    tpl_consts: Dict[str, str] = {}
    const_tpl_re = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:/\*.*?\*/\s*)?`((?:\\.|[^`\\])*)`", re.S)
    for m in const_tpl_re.finditer(js_src):
        name, raw_tpl = m.group(1), m.group(2)
        tpl_consts[name] = raw_tpl

    def resolve_interpolations(body: str, depth: int = 0) -> Tuple[str, bool]:
        if depth > 6:
            return body, False
        fully_resolved = True

        def _sub(m: re.Match[str]) -> str:
            nonlocal fully_resolved
            expr = m.group(1).strip()
            if expr in tpl_consts:
                sub_res, ok = resolve_interpolations(tpl_consts[expr], depth + 1)
                if not ok:
                    fully_resolved = False
                return sub_res
            if re.match(r"^[+-]?\d+$", expr):
                return expr
            if re.match(r"^[+-]?(?:\d+\.\d*|\.\d+)$", expr):
                return expr
            # Unknown runtime JS expression: substitute `1` if followed by `.` else `1.0` for static scan, skip strict GPU compile
            fully_resolved = False
            return "1"

        res = re.sub(r"\$\{([^}]*)\}", _sub, body)
        return res, fully_resolved

    # Rule 5b: `side: undefined` or ternary returning `undefined`
    side_undef_re = re.compile(
        r"\bside\s*:\s*(?:undefined\b|[^,}\n;]*\?\s*[^,:\n]*:\s*undefined\b|[^,}\n;]*\?\s*undefined\s*:)"
    )
    for m in side_undef_re.finditer(clean_js):
        ln = base_line + line_of_offset(clean_js, m.start()) - 1
        issues.append(
            Issue(
                "ERROR",
                where_prefix,
                ln,
                "`side` passed `undefined` (triggers Three.js console warning); specify `THREE.FrontSide` or `THREE.DoubleSide` explicitly.",
            )
        )

    # Rule 5c: `TextureLoader().load(...)` without `.colorSpace` in the host block
    for m in re.finditer(r"\bTextureLoader\s*\([^)]*\)\s*\.load\s*\(", clean_js):
        if ".colorSpace" not in clean_js:
            ln = base_line + line_of_offset(clean_js, m.start()) - 1
            issues.append(
                Issue(
                    "WARN",
                    where_prefix,
                    ln,
                    "`TextureLoader().load()` used without explicit `.colorSpace` (`THREE.SRGBColorSpace` for albedo vs `THREE.NoColorSpace` for normal/data maps).",
                )
            )

    # Scan `RawShaderMaterial({ ... })` and `ShaderMaterial({ ... })` calls for Rule 1 and Rule 5a
    mat_re = re.compile(r"\b(RawShaderMaterial|ShaderMaterial)\s*\(\s*\{")
    shader_stage_hints: Dict[int, str] = {}
    flagged_dup_version_offsets: Set[int] = set()

    pos = 0
    while True:
        m = mat_re.search(clean_js, pos)
        if not m:
            break
        mat_kind = m.group(1)
        brace_open = m.end() - 1
        brace_close = find_matching_delim(clean_js, brace_open, "{", "}")
        opts = clean_js[brace_open + 1:brace_close]
        raw_opts = js_src[brace_open + 1:brace_close]
        has_glsl3 = bool(re.search(r"\bglslVersion\s*:\s*(?:THREE\.)?GLSL3\b", opts))

        # Rule 5a: Built-in uniforms inside `RawShaderMaterial({ uniforms: { ... } })`
        if mat_kind == "RawShaderMaterial":
            m_u = re.search(r"\buniforms\s*:\s*\{", opts)
            if m_u:
                u_open = m_u.end() - 1
                u_close = find_matching_delim(opts, u_open, "{", "}")
                u_body = opts[u_open + 1:u_close]
                for bu in sorted(THREE_BUILTIN_UNIFORMS):
                    m_bu = re.search(rf"\b{re.escape(bu)}\s*:", u_body)
                    if m_bu:
                        abs_off = brace_open + 1 + u_open + 1 + m_bu.start()
                        ln = base_line + line_of_offset(clean_js, abs_off) - 1
                        issues.append(
                            Issue(
                                "ERROR",
                                where_prefix,
                                ln,
                                f"Built-in `{bu}` must not be passed in `RawShaderMaterial.uniforms` (Three.js binds it automatically; only declare `uniform ... {bu};` in GLSL).",
                            )
                        )

        # Check `vertexShader` & `fragmentShader` properties for stage hints and Rule 1 (`#version` + `GLSL3`)
        for prop, stg in (("vertexShader", "vert"), ("fragmentShader", "frag")):
            m_p = re.search(rf"\b{prop}\s*:\s*(?:/\*.*?\*/\s*)?(`|(?:[A-Za-z_$][\w$]*))", raw_opts, re.S)
            if not m_p:
                continue
            token = m_p.group(1)
            prop_abs_off = brace_open + 1 + m_p.start(1)
            if token == "`":
                shader_stage_hints[prop_abs_off] = stg
                # Extract literal content up to closing unescaped backtick
                end_bt = prop_abs_off + 1
                while end_bt < len(js_src):
                    if js_src[end_bt] == "\\" and end_bt + 1 < len(js_src):
                        end_bt += 2
                        continue
                    if js_src[end_bt] == "`":
                        break
                    end_bt += 1
                sh_body = js_src[prop_abs_off + 1:end_bt]
                if has_glsl3 and re.search(r"#\s*version\b", sh_body):
                    flagged_dup_version_offsets.add(prop_abs_off)
                    ln = base_line + line_of_offset(js_src, prop_abs_off) - 1
                    issues.append(
                        Issue(
                            "ERROR",
                            where_prefix,
                            ln,
                            f"`{prop}` contains `#version` while `glslVersion: THREE.GLSL3` is set (produces duplicate `#version 300 es` compile failure in Three.js).",
                        )
                    )
            elif token in tpl_consts:
                sh_body = tpl_consts[token]
                if has_glsl3 and re.search(r"#\s*version\b", sh_body):
                    ln = base_line + line_of_offset(js_src, prop_abs_off) - 1
                    issues.append(
                        Issue(
                            "ERROR",
                            where_prefix,
                            ln,
                            f"`{prop}: {token}` contains `#version` while `glslVersion: THREE.GLSL3` is set (produces duplicate `#version 300 es` compile failure in Three.js).",
                        )
                    )

        pos = brace_close + 1

    # Also flag any `/* glsl */ \`#version 300 es...` template string in Three.js code even if assigned to a helper var first
    uses_three = bool(re.search(r"\b(?:THREE|RawShaderMaterial|ShaderMaterial|GLSL3)\b", clean_js))
    extracted: List[Tuple[str, str, str, bool]] = []
    tpl_re = re.compile(r"`((?:\\.|[^`\\])*)`", re.S)
    for idx, m in enumerate(tpl_re.finditer(js_src), start=1):
        raw_body = m.group(1)
        resolved_body, fully_ok = resolve_interpolations(raw_body)
        if not GLSL_HINT_RE.search(resolved_body):
            continue
        tpl_off = m.start()
        ln = base_line + line_of_offset(js_src, tpl_off) - 1
        if uses_three and tpl_off not in flagged_dup_version_offsets and re.search(r"^\s*#\s*version\b", raw_body):
            issues.append(
                Issue(
                    "ERROR",
                    where_prefix,
                    ln,
                    "Inline GLSL template literal starts with `#version` inside Three.js host code; omit `#version` when using `glslVersion: THREE.GLSL3`.",
                )
            )
        stg = shader_stage_hints.get(tpl_off, "")
        label = f"{where_prefix} (inline shader #{idx} @L{ln}{':' + stg + 'Shader' if stg else ''})"
        extracted.append((label, resolved_body, stg, fully_ok))

    return issues, extracted


def extract_from_markdown(md_src: str, path: pathlib.Path) -> Tuple[List[Issue], List[Tuple[str, str, str, bool]]]:
    """Rule 6: Only extract fenced ```glsl and ```js/ts code blocks from Markdown files; ignore prose."""
    issues: List[Issue] = []
    units: List[Tuple[str, str, str, bool]] = []
    fence_re = re.compile(r"^```([A-Za-z0-9_+-]*)[ \t]*\n(.*?)^```", re.M | re.S)
    for idx, m in enumerate(fence_re.finditer(md_src), start=1):
        lang = m.group(1).strip().lower()
        body = m.group(2)
        fence_start_line = line_of_offset(md_src, m.start()) + 1
        if lang in ("glsl", "vert", "frag", "glsl3"):
            stg = "vert" if lang == "vert" else ("frag" if lang == "frag" else "")
            has_interp = "${" in body
            sanitized = re.sub(r"\$\{[^}]*\}", "1.0", body)
            units.append((f"{path} (glsl fence #{idx} @L{fence_start_line})", sanitized, stg, not has_interp))
        elif lang in ("js", "javascript", "ts", "typescript", "tsx", "jsx", "html"):
            js_issues, js_units = inspect_js_host_code(body, str(path), base_line=fence_start_line)
            issues.extend(js_issues)
            units.extend(js_units)
    return issues, units


# ---------------------------------------------------------------------------
# Rule 7: Real Compiler Backends (`glslangValidator` OR Headless WebGL 2 CDP)
# ---------------------------------------------------------------------------

def find_headless_browser() -> Optional[str]:
    candidates = [
        os.environ.get("CHROME_BIN", ""),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        shutil.which("google-chrome") or "",
        shutil.which("chromium") or "",
        shutil.which("msedge") or "",
        shutil.which("chrome") or "",
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


def _ws_connect(ws_url: str) -> socket.socket:
    # ws://127.0.0.1:<port>/devtools/page/<id>
    without_scheme = ws_url[len("ws://"):]
    host_port, path = without_scheme.split("/", 1)
    host, port_s = host_port.split(":")
    sock = socket.create_connection((host, int(port_s)), timeout=10.0)
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    req = (
        f"GET /{path} HTTP/1.1\r\n"
        f"Host: {host_port}\r\n"
        f"Upgrade: websocket\r\n"
        f"Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        f"Sec-WebSocket-Version: 13\r\n\r\n"
    )
    sock.sendall(req.encode("ascii"))
    resp = b""
    while b"\r\n\r\n" not in resp:
        chunk = sock.recv(4096)
        if not chunk:
            raise RuntimeError("CDP WebSocket handshake closed early")
        resp += chunk
    return sock


def _ws_send_text(sock: socket.socket, text: str) -> None:
    payload = text.encode("utf-8")
    mask = os.urandom(4)
    header = bytearray([0x81])
    n = len(payload)
    if n < 126:
        header.append(0x80 | n)
    elif n < 65536:
        header.append(0x80 | 126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(0x80 | 127)
        header.extend(struct.pack("!Q", n))
    header.extend(mask)
    masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
    sock.sendall(bytes(header) + masked)


def _ws_recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise RuntimeError("CDP WebSocket EOF")
        buf.extend(chunk)
    return bytes(buf)


def _ws_recv_json(sock: socket.socket, target_id: int) -> dict:
    while True:
        b0, b1 = _ws_recv_exact(sock, 2)
        opcode = b0 & 0x0F
        masked = bool(b1 & 0x80)
        length = b1 & 0x7F
        if length == 126:
            length = struct.unpack("!H", _ws_recv_exact(sock, 2))[0]
        elif length == 127:
            length = struct.unpack("!Q", _ws_recv_exact(sock, 8))[0]
        mask_key = _ws_recv_exact(sock, 4) if masked else b""
        data = _ws_recv_exact(sock, length)
        if masked:
            data = bytes(b ^ mask_key[i & 3] for i, b in enumerate(data))
        if opcode == 0x8:
            raise RuntimeError("CDP WebSocket closed")
        if opcode == 0x9:  # ping -> pong
            pong = bytearray([0x8A, 0x80, 0, 0, 0, 0])
            sock.sendall(bytes(pong))
            continue
        if opcode == 0x1:
            msg = json.loads(data.decode("utf-8", errors="replace"))
            if msg.get("id") == target_id:
                return msg


def compile_units_headless_webgl2(
    browser_bin: str,
    batch: Sequence[Tuple[str, str, str]],
) -> Tuple[int, List[Issue]]:
    """
    Compile `(where, stage, glsl300_src)` units using real browser WebGL 2 + `WEBGL_debug_shaders`.
    """
    if not batch:
        return 0, []
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile_dir:
        proc = subprocess.Popen(
            [
                browser_bin,
                "--headless=new",
                "--remote-debugging-port=0",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-extensions",
                f"--user-data-dir={profile_dir}",
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            port: Optional[int] = None
            deadline = time.monotonic() + 10.0
            assert proc.stderr is not None
            while time.monotonic() < deadline:
                line = proc.stderr.readline()
                if not line:
                    if proc.poll() is not None:
                        break
                    continue
                m = re.search(r"ws://127\.0\.0\.1:(\d+)/", line)
                if m:
                    port = int(m.group(1))
                    break
            if port is None:
                return 0, [Issue("WARN", "glsl_check", 0, "Headless browser started without exposing CDP port.")]

            # Poll `/json/list` for the page target
            page_ws: Optional[str] = None
            for _ in range(25):
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2.0) as r:
                        targets = json.loads(r.read().decode("utf-8"))
                    for t in targets:
                        if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                            page_ws = t["webSocketDebuggerUrl"]
                            break
                    if page_ws:
                        break
                except Exception:
                    pass
                time.sleep(0.08)

            if not page_ws:
                return 0, [Issue("WARN", "glsl_check", 0, "Could not attach to headless browser page target.")]

            payload_items = [{"where": w, "stage": stg, "src": src} for w, stg, src in batch]
            js_expr = f"""(() => {{
              const canvas = document.createElement('canvas');
              const gl = canvas.getContext('webgl2');
              if (!gl) return {{ fatal: 'WebGL2 unavailable in headless browser' }};
              const dbg = gl.getExtension('WEBGL_debug_shaders');
              const items = {json.dumps(payload_items)};
              const results = [];
              for (const it of items) {{
                const sh = gl.createShader(it.stage === 'vert' ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER);
                gl.shaderSource(sh, it.src);
                gl.compileShader(sh);
                const ok = !!gl.getShaderParameter(sh, gl.COMPILE_STATUS);
                const log = (gl.getShaderInfoLog(sh) || '').trim();
                const hlsl = (ok && dbg) ? (dbg.getTranslatedShaderSource(sh) || '') : '';
                gl.deleteShader(sh);
                if (!ok || log) {{
                  results.push({{ where: it.where, ok, log, hasHlsl: hlsl.length > 0 }});
                }}
              }}
              return {{ compiled: items.length, results }};
            }})()"""

            sock = _ws_connect(page_ws)
            try:
                _ws_send_text(
                    sock,
                    json.dumps(
                        {
                            "id": 1,
                            "method": "Runtime.evaluate",
                            "params": {"expression": js_expr, "returnByValue": True},
                        }
                    ),
                )
                resp = _ws_recv_json(sock, 1)
                try:
                    _ws_send_text(sock, json.dumps({"id": 2, "method": "Browser.close"}))
                except Exception:
                    pass
            finally:
                sock.close()

            val = resp.get("result", {}).get("result", {}).get("value", {})
            if "fatal" in val:
                return 0, [Issue("WARN", "glsl_check", 0, f"Headless WebGL2 compiler: {val['fatal']}")]

            issues: List[Issue] = []
            for r in val.get("results", []):
                w = r["where"]
                log_text = " | ".join(ln.strip() for ln in r["log"].splitlines() if ln.strip())[:500]
                if not r["ok"]:
                    issues.append(Issue("ERROR", w, 1, f"WebGL2 compiler: {log_text}"))
                elif "warning" in log_text.lower():
                    issues.append(Issue("WARN", w, 1, f"WebGL2 compiler warning: {log_text}"))
            return int(val.get("compiled", 0)), issues
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=3.0)
            except Exception:
                proc.kill()


THREE_BUILTIN_DECLS_VERT = """uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat3 normalMatrix;
uniform vec3 cameraPosition;
"""

THREE_BUILTIN_DECLS_FRAG = """uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
"""


def inject_missing_three_builtins(src: str, stage: str) -> str:
    """When Three.js `ShaderMaterial` (or a `RawShaderMaterial` snippet relying on Three preamble) omits explicit
    declarations for built-ins it references, synthesize minimal declarations for standalone WebGL2 compilation."""
    clean = strip_comments_keep_lines(src)
    needed_lines: List[str] = []
    pool = (
        [
            ("modelMatrix", "uniform mat4 modelMatrix;"),
            ("modelViewMatrix", "uniform mat4 modelViewMatrix;"),
            ("projectionMatrix", "uniform mat4 projectionMatrix;"),
            ("viewMatrix", "uniform mat4 viewMatrix;"),
            ("normalMatrix", "uniform mat3 normalMatrix;"),
            ("cameraPosition", "uniform vec3 cameraPosition;"),
            ("position", "in vec3 position;"),
            ("normal", "in vec3 normal;"),
            ("uv", "in vec2 uv;"),
        ]
        if stage == "vert"
        else [
            ("viewMatrix", "uniform mat4 viewMatrix;"),
            ("cameraPosition", "uniform vec3 cameraPosition;"),
        ]
    )
    for sym, decl in pool:
        if re.search(rf"\b{sym}\b", clean) and not re.search(
            rf"\b(?:uniform|in|attribute)\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+[^;]*\b{sym}\b",
            clean,
        ):
            needed_lines.append(decl)
    if not needed_lines:
        return src
    inj = "\n".join(needed_lines)
    prec_matches = list(re.finditer(r"^\s*precision\s+(?:highp|mediump|lowp)\s+\w+\s*;\s*$", src, re.M))
    if prec_matches:
        end_pos = prec_matches[-1].end()
        return src[:end_pos] + "\n" + inj + "\n" + src[end_pos:]
    return "precision highp float;\nprecision highp int;\n" + inj + "\n" + src


def build_compile_batch(
    candidates: Sequence[Tuple[str, str, str, bool, bool]],
) -> List[Tuple[str, str, str]]:
    """
    Convert `(where, code, stage_hint, is_defs, can_gpu_compile)` into standalone `#version 300 es` units `(where, stage, src)`.
    """
    lib_instance = None
    glsl_tools_mod = None
    if (SCRIPT_DIR / "glsl_tools.py").is_file() and RES_GLSL_DIR.is_dir():
        if str(SCRIPT_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPT_DIR))
        try:
            import glsl_tools  # type: ignore

            glsl_tools_mod = glsl_tools
            lib_instance = glsl_tools.Library(RES_GLSL_DIR)
        except Exception:
            glsl_tools_mod = None

    batch: List[Tuple[str, str, str]] = []
    for where, code, stage_hint, is_defs, can_gpu_compile in candidates:
        if not can_gpu_compile:
            continue
        clean = strip_comments_keep_lines(code)
        # Skip partial Three.js `onBeforeCompile` chunks (`#include <...>`)
        if re.search(r"#\s*include\s*<(?:common|begin_vertex|project_vertex|opaque_fragment|tonemapping_fragment)", clean):
            continue
        stage = stage_hint or detect_shader_stage(clean, where)
        has_main = bool(re.search(r"\bvoid\s+main\s*\(", clean))
        has_ver = bool(re.search(r"^\s*#\s*version\s+300\s+es\b", clean, re.M))

        if has_main:
            body = re.sub(r"^\s*#\s*version\b[^\n]*\n?", "", code, count=1, flags=re.M)
            if glsl_tools_mod is not None and lib_instance is not None:
                # Bundle any library functions referenced by name
                _, lib_code, deps = lib_instance.bundle(body, keep_docs=False)
                if deps:
                    body = lib_code + "\n" + body
            body = inject_missing_three_builtins(body, stage)
            if stage == "frag" and not re.search(r"\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;", body):
                if not has_ver:
                    body = "precision highp float;\nprecision highp int;\n" + body
            elif stage == "vert" and not re.search(r"\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;", body):
                body = "precision highp float;\nprecision highp int;\n" + body
            batch.append((where, stage, "#version 300 es\n" + body))
        elif is_defs and glsl_tools_mod is not None and lib_instance is not None and where.endswith(".glsl"):
            # Compile library module definitions
            mod_stem = pathlib.Path(where).stem
            units = glsl_tools_mod.library_compile_units(lib_instance)
            key = f"resources/glsl/{mod_stem}.glsl"
            if key in units:
                batch.append((where, "frag", units[key]))
    return batch


def run_compiler_backend(
    candidates: Sequence[Tuple[str, str, str, bool, bool]],
    allow_browser: bool = True,
) -> Tuple[str, List[Issue]]:
    batch = build_compile_batch(candidates)
    if not batch:
        return "0 completable unit(s)", []

    exe = shutil.which("glslangValidator")
    if exe:
        issues: List[Issue] = []
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = pathlib.Path(tmp)
            for i, (where, stage, src) in enumerate(batch):
                ext = ".vert" if stage == "vert" else ".frag"
                p = tmp_dir / f"unit_{i}{ext}"
                p.write_text(src, encoding="utf-8")
                res = subprocess.run([exe, str(p)], capture_output=True, text=True)
                if res.returncode != 0:
                    err_lines = [ln.strip() for ln in (res.stdout + "\n" + res.stderr).splitlines() if "ERROR" in ln]
                    summary = "; ".join(err_lines[:5]) or res.stdout.strip()[:300]
                    issues.append(Issue("ERROR", where, 1, f"glslangValidator: {summary}"))
        return f"compiled {len(batch)} unit(s) with glslangValidator", issues

    if allow_browser:
        browser = find_headless_browser()
        if browser:
            n_comp, b_issues = compile_units_headless_webgl2(browser, batch)
            if n_comp > 0:
                b_name = pathlib.Path(browser).stem
                return f"compiled {n_comp} unit(s) via headless {b_name} WebGL2 + WEBGL_debug_shaders", b_issues

    return (
        "NO COMPILER AVAILABLE",
        [
            Issue(
                "WARN",
                "glsl_check",
                0,
                "Neither `glslangValidator` nor a headless WebGL 2 browser (`chrome`/`msedge`) was available; shaders were static-checked only.",
            )
        ],
    )


def collect_unique_targets(raw_args: Sequence[str]) -> Tuple[List[pathlib.Path], bool]:
    if not raw_args:
        if RES_GLSL_DIR.is_dir():
            return sorted(p.resolve() for p in RES_GLSL_DIR.glob("*.glsl")), True
        return [], True

    seen: Set[pathlib.Path] = set()
    ordered: List[pathlib.Path] = []

    def _add(p: pathlib.Path) -> None:
        rp = p.resolve()
        if rp not in seen:
            seen.add(rp)
            ordered.append(rp)

    for item in raw_args:
        # Expand globs on Windows shells when passed literally (`resources/*.md`)
        if any(ch in item for ch in ("*", "?")):
            parent = pathlib.Path(item).parent
            pat = pathlib.Path(item).name
            base = parent if str(parent) != "" else pathlib.Path(".")
            for gp in sorted(base.glob(pat)):
                if gp.is_file():
                    _add(gp)
            continue
        p = pathlib.Path(item)
        if p.is_dir():
            for ext in ("*.glsl", "*.frag", "*.vert", "*.md"):
                for child in sorted(p.rglob(ext)):
                    if child.name == "LIBRARY_INDEX.md":
                        continue
                    _add(child)
        else:
            _add(p)

    return ordered, False


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Validate WebGL 2 / GLSL ES 3.00 shaders and Three.js shader hosts.")
    parser.add_argument(
        "files",
        nargs="*",
        help="Shader (.glsl/.frag/.vert), host (.html/.js/.ts), markdown (.md), or directories. Defaults to resources/glsl/*.glsl.",
    )
    parser.add_argument("--defs", action="store_true", help="Treat standalone `.glsl` inputs as helper definitions.")
    parser.add_argument("--strict-warnings", action="store_true", help="Fail with exit code 1 on warnings as well as errors.")
    parser.add_argument("--no-browser-compile", action="store_true", help="Disable headless browser WebGL 2 compilation fallback.")
    args = parser.parse_args(argv)

    targets, default_lib_mode = collect_unique_targets(args.files)
    if not targets:
        print("No files found to check.", file=sys.stderr)
        return 1

    all_issues: List[Issue] = []
    compile_candidates: List[Tuple[str, str, str, bool, bool]] = []
    checked_units = 0

    for path in targets:
        if not path.is_file():
            all_issues.append(Issue("ERROR", str(path), 0, "File does not exist."))
            continue
        raw = path.read_text(encoding="utf-8", errors="replace")
        suffix = path.suffix.lower()

        if suffix == ".md":
            md_issues, md_units = extract_from_markdown(raw, path)
            all_issues.extend(md_issues)
            for label, code, stg, can_gpu in md_units:
                checked_units += 1
                is_defs = not bool(re.search(r"\bvoid\s+main\s*\(", code))
                all_issues.extend(validate_glsl_snippet(code, label, is_defs_only=is_defs))
                compile_candidates.append((label, code, stg, is_defs, can_gpu and not is_defs))
        elif suffix in (".html", ".htm", ".js", ".mjs", ".ts", ".tsx", ".jsx"):
            js_issues, js_units = inspect_js_host_code(raw, str(path))
            all_issues.extend(js_issues)
            for label, code, stg, can_gpu in js_units:
                checked_units += 1
                is_defs = not bool(re.search(r"\bvoid\s+main\s*\(", code))
                all_issues.extend(validate_glsl_snippet(code, label, is_defs_only=is_defs))
                compile_candidates.append((label, code, stg, is_defs, can_gpu and not is_defs))
        else:
            checked_units += 1
            is_defs = args.defs or default_lib_mode or (RES_GLSL_DIR in path.parents)
            all_issues.extend(validate_glsl_snippet(raw, str(path), is_defs_only=is_defs))
            compile_candidates.append((str(path), raw, "", is_defs, True))

    if default_lib_mode and (SCRIPT_DIR / "glsl_tools.py").is_file():
        if str(SCRIPT_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPT_DIR))
        import glsl_tools  # type: ignore

        lib = glsl_tools.Library(RES_GLSL_DIR)
        for finding in glsl_tools.lint_library(lib):
            sev = "ERROR" if finding.level == "error" else "WARN"
            all_issues.append(Issue(sev, finding.where, 0, finding.message))

    compiler_note, comp_issues = run_compiler_backend(
        compile_candidates,
        allow_browser=not args.no_browser_compile,
    )
    all_issues.extend(comp_issues)

    errors = [iss for iss in all_issues if iss.severity == "ERROR"]
    warnings = [iss for iss in all_issues if iss.severity != "ERROR"]

    for iss in all_issues:
        print(iss.format())

    print(
        f"Checked {checked_units} shader unit(s) ({compiler_note}): "
        f"{len(errors)} error(s), {len(warnings)} warning(s)."
    )

    if errors or (args.strict_warnings and warnings):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
