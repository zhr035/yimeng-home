import type { MasterPostPipeline } from './post-pipeline';
import type { ActKey } from './types';
import type { VramSummary } from './vram-ledger';

export interface PerfReportJson {
  capturedAt: string;
  userAgent: string;
  tier: string;
  qualityScale: number;
  resolution: { width: number; height: number; megapixels: number };
  act: ActKey;
  frameTimeMs: {
    sampleCount600: number;
    p50: number;
    p95: number;
    medianFps: number;
  };
  vram: {
    totalMb: number;
    peakMb: number;
    rtMb: number;
    texMb: number;
    geoMb: number;
    limitMb: number;
    withinBudget: boolean;
    topEntries: Array<{ category: string; label: string; mb: number }>;
  };
  renderInfo: {
    drawCalls: number;
    triangles: number;
  };
  recent20sSamples: Array<{ tMs: number; dtMs: number; calls: number; tris: number; vramMb: number }>;
}

function percentile(sorted: Float32Array, len: number, q: number): number {
  if (len <= 0) return 0;
  const pos = Math.min(len - 1, Math.max(0, Math.floor(q * (len - 1))));
  return sorted[pos];
}

/**
 * Live 600-frame p50/p95 & VRAM accounting monitor (`?perf=1` + `P` key 20s JSON export, §5.4).
 */
export class PerfMonitor {
  private readonly pipeline: MasterPostPipeline;
  private readonly visible: boolean;
  private readonly panelEl: HTMLElement | null;

  private readonly ring600 = new Float32Array(600);
  private readonly sortScratch = new Float32Array(600);
  private ringCount = 0;
  private ringCursor = 0;

  private readonly history20s: Array<{
    nowMs: number;
    dtMs: number;
    calls: number;
    tris: number;
    vramMb: number;
  }> = [];

  private lastDrawCalls = 0;
  private lastTriangles = 0;
  private lastUiRefreshMs = 0;
  private currentActKey: ActKey = 'a1';

  constructor(pipeline: MasterPostPipeline, showPanel: boolean) {
    this.pipeline = pipeline;
    this.visible = showPanel;

    if (showPanel) {
      let el = document.getElementById('perf-panel');
      if (!el) {
        el = document.createElement('aside');
        el.id = 'perf-panel';
        el.className = 'perf-panel';
        el.setAttribute('aria-label', '性能与显存监控');
        document.body.appendChild(el);
      }
      el.hidden = false;
      this.panelEl = el;
    } else {
      const existing = document.getElementById('perf-panel');
      if (existing) existing.hidden = true;
      this.panelEl = null;
    }
  }

  beginFrame(): void {
    this.pipeline.renderer.info.reset();
  }

  endFrame(nowMs: number, rawDtMs: number, actKey: ActKey): void {
    this.currentActKey = actKey;
    const info = this.pipeline.renderer.info.render;
    this.lastDrawCalls = info.calls;
    this.lastTriangles = info.triangles;

    if (rawDtMs > 0 && rawDtMs < 250) {
      this.ring600[this.ringCursor] = rawDtMs;
      this.ringCursor = (this.ringCursor + 1) % 600;
      if (this.ringCount < 600) this.ringCount++;

      const vramMb = Number(this.pipeline.ledger.getTotalMb().toFixed(2));
      this.history20s.push({
        nowMs,
        dtMs: Number(rawDtMs.toFixed(2)),
        calls: this.lastDrawCalls,
        tris: this.lastTriangles,
        vramMb,
      });

      const cutoff = nowMs - 20_000;
      while (this.history20s.length > 0 && this.history20s[0].nowMs < cutoff) {
        this.history20s.shift();
      }
    }

    if (this.visible && this.panelEl && nowMs - this.lastUiRefreshMs >= 240) {
      this.lastUiRefreshMs = nowMs;
      this.renderPanelDom();
    }
  }

  private computeStats600(): { p50: number; p95: number; count: number } {
    const n = this.ringCount;
    if (n === 0) return { p50: 16.6, p95: 16.6, count: 0 };
    for (let i = 0; i < n; i++) {
      this.sortScratch[i] = this.ring600[i];
    }
    const sub = this.sortScratch.subarray(0, n);
    sub.sort();
    return {
      p50: Number(percentile(sub, n, 0.5).toFixed(2)),
      p95: Number(percentile(sub, n, 0.95).toFixed(2)),
      count: n,
    };
  }

  private renderPanelDom(): void {
    if (!this.panelEl) return;
    const { p50, p95 } = this.computeStats600();
    const fps = p50 > 0 ? Math.round(1000 / p50) : 60;
    const vram: VramSummary = this.pipeline.ledger.getSummary();
    const { width, height, qualityScale, budget } = this.pipeline;
    const mp = ((width * height) / 1_000_000).toFixed(2);
    const tierTag = `${budget.tier.toUpperCase()}${budget.isMobile ? '·M' : '·D'}`;
    const mb = 1024 * 1024;

    this.panelEl.textContent =
      `TIER ${tierTag} (${qualityScale.toFixed(2)}x) | ${width}×${height} (${mp}MP)\n` +
      `FRAME p50 ${p50.toFixed(1)}ms (${fps}fps) · p95 ${p95.toFixed(1)}ms\n` +
      `VRAM ${vram.totalMb.toFixed(1)} / ${budget.vramLimitMb} MB ` +
      `(RT ${(vram.rtBytes / mb).toFixed(1)} · Tex ${(vram.texBytes / mb).toFixed(1)} · Geo ${(vram.geoBytes / mb).toFixed(1)})\n` +
      `DRAW ${this.lastDrawCalls} calls · ${this.lastTriangles.toLocaleString()} tris  [P: 复制JSON]`;
  }

  buildReport(): PerfReportJson {
    const { p50, p95, count } = this.computeStats600();
    const vram = this.pipeline.ledger.getSummary();
    const { width, height, qualityScale, budget } = this.pipeline;
    const mb = 1024 * 1024;
    const baseMs = this.history20s.length > 0 ? this.history20s[0].nowMs : 0;

    const sortedEntries = [...vram.entries]
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 16)
      .map((e) => ({
        category: e.category,
        label: e.label,
        mb: Number((e.bytes / mb).toFixed(2)),
      }));

    return {
      capturedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      tier: `${budget.tier}${budget.isMobile ? '-mobile' : '-desktop'}`,
      qualityScale,
      resolution: {
        width,
        height,
        megapixels: Number(((width * height) / 1_000_000).toFixed(3)),
      },
      act: this.currentActKey,
      frameTimeMs: {
        sampleCount600: count,
        p50,
        p95,
        medianFps: p50 > 0 ? Number((1000 / p50).toFixed(1)) : 60,
      },
      vram: {
        totalMb: vram.totalMb,
        peakMb: vram.peakMb,
        rtMb: Number((vram.rtBytes / mb).toFixed(2)),
        texMb: Number((vram.texBytes / mb).toFixed(2)),
        geoMb: Number((vram.geoBytes / mb).toFixed(2)),
        limitMb: budget.vramLimitMb,
        withinBudget: vram.totalMb <= budget.vramLimitMb,
        topEntries: sortedEntries,
      },
      renderInfo: {
        drawCalls: this.lastDrawCalls,
        triangles: this.lastTriangles,
      },
      recent20sSamples: this.history20s.map((s) => ({
        tMs: Math.round(s.nowMs - baseMs),
        dtMs: s.dtMs,
        calls: s.calls,
        tris: s.tris,
        vramMb: s.vramMb,
      })),
    };
  }

  dispose(): void {
    if (this.panelEl) {
      this.panelEl.hidden = true;
    }
  }
}
