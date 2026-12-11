/** @type {readonly ['stone', 'bronze', 'observatory']} */
export const BEACON_STYLES = Object.freeze(['stone', 'bronze', 'observatory']);

/** @type {readonly ['amber', 'azure', 'ivory', 'cinnabar']} */
export const BEACON_COLORS = Object.freeze(['amber', 'azure', 'ivory', 'cinnabar']);

/**
 * Deterministic 32-bit Mulberry32 PRNG.
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Derive deterministic lighthouse & islet DNA solely from `site.id`.
 * Follows DESIGN_PLAN_v2.md §4.2.1:
 *   seed = Math.imul(siteId, 2654435761) >>> 0
 *   rng draws in fixed order: rockSeed, subRockCount (0-2), autoStyle, autoColor.
 * @param {number} siteId
 */
export function deriveBeaconDna(siteId) {
  const idInt = Math.trunc(Number(siteId) || 0);
  const seed = Math.imul(idInt, 2654435761) >>> 0;
  const rng = mulberry32(seed);
  const rockSeed = Math.floor(rng() * 1_000_000_000);
  const subRockCount = Math.floor(rng() * 3);
  const autoStyle = BEACON_STYLES[Math.floor(rng() * BEACON_STYLES.length)];
  const autoColor = BEACON_COLORS[Math.floor(rng() * BEACON_COLORS.length)];
  return { seed, rockSeed, subRockCount, autoStyle, autoColor };
}

/**
 * Resolve concrete beacon style & color (expanding `'auto'` deterministically via `siteId`).
 * @param {number} siteId
 * @param {string | null | undefined} rawStyle
 * @param {string | null | undefined} rawColor
 * @returns {{ beaconStyle: 'stone' | 'bronze' | 'observatory', beaconColor: 'amber' | 'azure' | 'ivory' | 'cinnabar' }}
 */
export function resolveBeaconAppearance(siteId, rawStyle, rawColor) {
  const dna = deriveBeaconDna(siteId);
  const beaconStyle =
    rawStyle === 'stone' || rawStyle === 'bronze' || rawStyle === 'observatory'
      ? rawStyle
      : dna.autoStyle;
  const beaconColor =
    rawColor === 'amber' || rawColor === 'azure' || rawColor === 'ivory' || rawColor === 'cinnabar'
      ? rawColor
      : dna.autoColor;
  return { beaconStyle, beaconColor };
}
