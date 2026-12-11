import type { ActKey, CinemaScene, EngineContext, PublicPayload } from './types';

export interface ActModule {
  key: ActKey;
  num: string;
  defaultLabel: string;
  tag: string;
  isEnabled(data: PublicPayload): boolean;
  load(): Promise<{ createScene(ctx: EngineContext, data: PublicPayload): CinemaScene }>;
}

/**
 * Single source of truth for implemented cinema acts (§3.3.1).
 * Directory popover, right chapter rail, and `O` key overview are all generated from this registry.
 * Unimplemented acts (`a3..a5`) are omitted until their respective work packages (`A3..A5`).
 */
export const ACTS: ActModule[] = [
  {
    key: 'a1',
    num: '01',
    defaultLabel: '纸上起风',
    tag: '晨曦手稿',
    // §3.1.3: Act 01 is never disabled
    isEnabled: () => true,
    load: () => import('../scenes/scene01-paper-origin'),
  },
  {
    key: 'a2',
    num: '02',
    defaultLabel: '星梦航线',
    tag: '折纸碧海',
    // §3.1.3 & §4.2.4: disabled when modules.sites is off, act.enabled is false, or sites list is empty
    isEnabled: (data) => {
      const act2 = data.acts?.find((a) => a.key === 'a2');
      return Boolean(data.modules.sites && act2?.enabled !== false && (data.sites?.length ?? 0) > 0);
    },
    load: () => import('../scenes/scene02-ocean-voyage'),
  },
];

export function getActiveActModules(data: PublicPayload): ActModule[] {
  return ACTS.filter((act) => act.isEnabled(data));
}
