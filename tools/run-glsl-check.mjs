import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'frontend', 'src');

function collectTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectTsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

const files = collectTsFiles(srcDir).sort();
if (files.length === 0) {
  console.error('[glsl-check] No .ts files found under frontend/src');
  process.exit(1);
}

const pythonBin = process.env.PYTHON || 'python';
const scriptPath = path.join(__dirname, 'glsl_check.py');
const res = spawnSync(pythonBin, [scriptPath, '--strict-warnings', ...files], {
  cwd: rootDir,
  stdio: 'inherit',
});

if (res.error) {
  console.error(`[glsl-check] Failed to run ${pythonBin}:`, res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);
