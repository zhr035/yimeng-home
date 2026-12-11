import type { ActModule } from './acts';
import type {
  ActKey,
  ActLifecycleState,
  CinemaScene,
  EngineContext,
  PublicPayload,
  TierBudget,
} from './types';

interface ManagedActSlot {
  module: ActModule;
  state: ActLifecycleState;
  scene: CinemaScene | null;
  loadPromise: Promise<CinemaScene> | null;
}

/**
 * Enforces the scene lifecycle & residency contract (§3.3.4):
 *   unloaded -> loading(import + create) -> warm(compileAsync) -> active <-> resident -> disposed
 *
 * Residency policy:
 *   - `currentIdx`     : `active`
 *   - `currentIdx + 1` : `warm` (preloaded & shader-compiled)
 *   - `currentIdx - 1` : `resident` (geometry/materials retained, medium RTs released via `parkResident()`)
 *   - all other acts   : `disposed`
 */
export class ActLifecycleManager {
  private readonly ctx: EngineContext;
  private data: PublicPayload;
  private slots: ManagedActSlot[];

  constructor(ctx: EngineContext, modules: ActModule[], data: PublicPayload) {
    this.ctx = ctx;
    this.data = data;
    this.slots = modules.map((module) => ({
      module,
      state: 'unloaded',
      scene: null,
      loadPromise: null,
    }));
  }

  getCount(): number {
    return this.slots.length;
  }

  getModules(): ActModule[] {
    return this.slots.map((s) => s.module);
  }

  getActKey(idx: number): ActKey {
    return this.slots[idx]?.module.key ?? 'a1';
  }

  getState(idx: number): ActLifecycleState {
    return this.slots[idx]?.state ?? 'unloaded';
  }

  getReadyScene(idx: number): CinemaScene | null {
    const slot = this.slots[idx];
    if (!slot || !slot.scene) return null;
    if (slot.state === 'active' || slot.state === 'warm') {
      return slot.scene;
    }
    return null;
  }

  getStatesSnapshot(): Array<{ key: ActKey; state: ActLifecycleState }> {
    return this.slots.map((s) => ({ key: s.module.key, state: s.state }));
  }

  async ensureWarm(idx: number): Promise<CinemaScene> {
    const slot = this.slots[idx];
    if (!slot) throw new Error(`Invalid act index ${idx}`);

    if (slot.scene && (slot.state === 'warm' || slot.state === 'active')) {
      return slot.scene;
    }

    if (slot.loadPromise) {
      return slot.loadPromise;
    }

    const p = (async () => {
      if (slot.scene && slot.state === 'resident') {
        slot.state = 'loading';
        const { width, height, aspect } = this.ctx.pipeline;
        slot.scene.resize(width, height, aspect);
        await slot.scene.warm();
        slot.state = 'warm';
        slot.loadPromise = null;
        return slot.scene;
      }

      slot.state = 'loading';
      const mod = await slot.module.load();
      const scene = mod.createScene(this.ctx, this.data);
      const { width, height, aspect } = this.ctx.pipeline;
      scene.resize(width, height, aspect);
      await scene.warm();
      slot.scene = scene;
      slot.state = 'warm';
      slot.loadPromise = null;
      return scene;
    })().catch((err) => {
      slot.loadPromise = null;
      if (!slot.scene) slot.state = 'unloaded';
      throw err;
    });

    slot.loadPromise = p;
    return p;
  }

  /**
   * Marks `activeIdx` as `active` and applies the residency window:
   *   `activeIdx - 1` -> `resident`
   *   `activeIdx + 1` -> `warm` (scheduled asynchronously if not yet warm)
   *   all others      -> `disposed`
   */
  applyResidencyWindow(activeIdx: number, scheduleNextPrewarm = true): void {
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (i === activeIdx) {
        if (slot.scene) slot.state = 'active';
      } else if (i === activeIdx + 1) {
        if (slot.scene && slot.state === 'active') {
          slot.state = 'warm';
        }
        if (scheduleNextPrewarm && slot.state !== 'warm' && !slot.loadPromise) {
          this.scheduleIdlePrewarm(i);
        }
      } else if (i === activeIdx - 1) {
        if (slot.scene && (slot.state === 'active' || slot.state === 'warm')) {
          slot.scene.parkResident?.();
          slot.state = 'resident';
        }
      } else {
        if (slot.scene) {
          try {
            slot.scene.dispose();
          } catch {
            // ignore
          }
          slot.scene = null;
          slot.loadPromise = null;
          slot.state = 'disposed';
        }
      }
    }
  }

  private scheduleIdlePrewarm(idx: number): void {
    const run = () => {
      const slot = this.slots[idx];
      if (!slot || slot.state === 'warm' || slot.state === 'active' || slot.loadPromise) return;
      void this.ensureWarm(idx).catch(() => {
        // ignore background prewarm failure; on-demand navigation will retry or hold
      });
    };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
      .requestIdleCallback;
    if (typeof ric === 'function') {
      ric(run, { timeout: 1200 });
    } else {
      window.setTimeout(run, 180);
    }
  }

  resizeAll(width: number, height: number, aspect: number): void {
    for (const slot of this.slots) {
      slot.scene?.resize(width, height, aspect);
    }
  }

  notifyTierChange(budget: TierBudget): void {
    for (const slot of this.slots) {
      slot.scene?.onTierChange?.(budget);
    }
  }

  /** Rebuilds a single active act in place (used by admin `?preview=1` live draft updates, §3.6). */
  async rebuildActWithPayload(idx: number, nextData: PublicPayload): Promise<CinemaScene> {
    this.data = nextData;
    const slot = this.slots[idx];
    if (!slot) throw new Error(`Invalid act index ${idx}`);
    if (slot.scene) {
      slot.scene.dispose();
      slot.scene = null;
      slot.state = 'disposed';
    }
    const rebuilt = await this.ensureWarm(idx);
    slot.state = 'active';
    return rebuilt;
  }

  disposeAll(): void {
    for (const slot of this.slots) {
      if (slot.scene) {
        try {
          slot.scene.dispose();
        } catch {
          // ignore
        }
        slot.scene = null;
      }
      slot.loadPromise = null;
      slot.state = 'disposed';
    }
  }
}
