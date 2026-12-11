import type * as THREE from 'three';

interface BakeEntry<T> {
  key: string;
  value: T;
  texture: THREE.Texture;
  dispose: () => void;
  lastUsed: number;
  pins: number;
}

export interface BakeLease<T> {
  value: T;
  texture: THREE.Texture;
  release: () => void;
}

/**
 * LRU procedural bake product cache (§3.3.4).
 * Mobile capacity is strictly capped at 3 items; desktop defaults to 6.
 * Pinned leases held by `active` / `warm` scenes are protected against mid-frame eviction;
 * unpinned entries are evicted in strict LRU order as soon as count exceeds capacity.
 */
export class BakeCache {
  private maxEntries: number;
  private clock = 1;
  private readonly store = new Map<string, BakeEntry<unknown>>();

  constructor(isMobile: boolean) {
    this.maxEntries = isMobile ? 3 : 6;
  }

  setMobileMode(isMobile: boolean): void {
    this.maxEntries = isMobile ? 3 : 6;
    this.evictIfNeeded();
  }

  acquire<T>(
    key: string,
    factory: () => { value: T; texture: THREE.Texture; dispose: () => void }
  ): BakeLease<T> {
    let entry = this.store.get(key) as BakeEntry<T> | undefined;
    if (!entry) {
      const built = factory();
      entry = {
        key,
        value: built.value,
        texture: built.texture,
        dispose: built.dispose,
        lastUsed: ++this.clock,
        pins: 0,
      };
      this.store.set(key, entry as BakeEntry<unknown>);
    } else {
      entry.lastUsed = ++this.clock;
    }

    entry.pins += 1;
    this.evictIfNeeded();

    let released = false;
    return {
      value: entry.value,
      texture: entry.texture,
      release: () => {
        if (released) return;
        released = true;
        const cur = this.store.get(key);
        if (cur) {
          cur.pins = Math.max(0, cur.pins - 1);
          cur.lastUsed = ++this.clock;
          this.evictIfNeeded();
        }
      },
    };
  }

  getSize(): number {
    return this.store.size;
  }

  disposeAll(): void {
    for (const entry of this.store.values()) {
      try {
        entry.dispose();
      } catch {
        // ignore
      }
    }
    this.store.clear();
  }

  private evictIfNeeded(): void {
    while (this.store.size > this.maxEntries) {
      let victim: BakeEntry<unknown> | null = null;
      for (const entry of this.store.values()) {
        if (entry.pins > 0) continue;
        if (!victim || entry.lastUsed < victim.lastUsed) {
          victim = entry;
        }
      }
      if (!victim) break; // all active items are currently pinned
      this.store.delete(victim.key);
      try {
        victim.dispose();
      } catch {
        // ignore
      }
    }
  }
}
