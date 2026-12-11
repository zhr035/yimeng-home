import type { BeaconColor, BeaconStyle } from './contract';

export declare const BEACON_STYLES: readonly BeaconStyle[];
export declare const BEACON_COLORS: readonly BeaconColor[];

export declare function mulberry32(seed: number): () => number;

export declare function deriveBeaconDna(siteId: number): {
  seed: number;
  rockSeed: number;
  subRockCount: number;
  autoStyle: BeaconStyle;
  autoColor: BeaconColor;
};

export declare function resolveBeaconAppearance(
  siteId: number,
  rawStyle?: string | null,
  rawColor?: string | null
): {
  beaconStyle: BeaconStyle;
  beaconColor: BeaconColor;
};
