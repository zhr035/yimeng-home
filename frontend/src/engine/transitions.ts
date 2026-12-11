import type { TransitionGfxRunner } from './transition-core';
import type { ActKey, TransitionPlugin } from './types';

export type TransitionName = 'fold' | 'wash' | 'line' | 'daybreak' | 'dissolve';

type TransitionLoader = () => Promise<{
  createTransition(gfx: TransitionGfxRunner): TransitionPlugin;
}>;

const TRANSITION_LOADERS: Record<string, TransitionLoader> = {
  fold: () => import('../transitions/fold'),
  dissolve: () => import('../transitions/dissolve'),
  // `wash`, `line`, `daybreak` will be registered in A3, A4, A5
};

/**
 * Fixed semantic act-pair binding (§3.4.1–§3.4.4):
 * - Forward `a1 -> a2` uses `fold`.
 * - Reverse (`a2 -> a1`), skipped acts, or arbitrary jump pairs use universal `dissolve`.
 */
export function resolveTransitionNameForPair(
  fromKey: ActKey,
  toKey: ActKey,
  isForwardAdjacent: boolean
): TransitionName {
  if (isForwardAdjacent) {
    if (fromKey === 'a1' && toKey === 'a2') return 'fold';
    if (fromKey === 'a2' && toKey === 'a3' && TRANSITION_LOADERS.wash) return 'wash';
    if (fromKey === 'a3' && toKey === 'a4' && TRANSITION_LOADERS.line) return 'line';
    if (fromKey === 'a4' && toKey === 'a5' && TRANSITION_LOADERS.daybreak) return 'daybreak';
  }
  return 'dissolve';
}

export class TransitionRegistry {
  private readonly gfx: TransitionGfxRunner;
  private readonly instances = new Map<string, TransitionPlugin>();
  private readonly inflight = new Map<string, Promise<TransitionPlugin>>();

  constructor(gfx: TransitionGfxRunner) {
    this.gfx = gfx;
  }

  getLoaded(name: string): TransitionPlugin | undefined {
    return this.instances.get(name);
  }

  async ensureTransition(name: string): Promise<TransitionPlugin> {
    const normalized = TRANSITION_LOADERS[name] ? name : 'dissolve';
    const cached = this.instances.get(normalized);
    if (cached) return cached;

    const pending = this.inflight.get(normalized);
    if (pending) return pending;

    const loader = TRANSITION_LOADERS[normalized] ?? TRANSITION_LOADERS.dissolve;
    const promise = loader()
      .then((mod) => {
        const plugin = mod.createTransition(this.gfx);
        this.gfx.warmTransition(plugin);
        this.instances.set(normalized, plugin);
        this.inflight.delete(normalized);
        return plugin;
      })
      .catch((err) => {
        this.inflight.delete(normalized);
        throw err;
      });

    this.inflight.set(normalized, promise);
    return promise;
  }

  dispose(): void {
    for (const plugin of this.instances.values()) {
      try {
        plugin.dispose();
      } catch {
        // ignore
      }
    }
    this.instances.clear();
    this.inflight.clear();
  }
}
