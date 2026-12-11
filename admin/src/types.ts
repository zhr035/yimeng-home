import type { ActKey } from '../../shared/contract';

export interface OverviewData {
  totalPv: number;
  totalUv: number;
  todayPv: number;
  todayUv: number;
  uniqueIps: number;
  bannedCount: number;
  runningDays: number;
  siteEnabled: boolean;
  icpNumber: string;
  policeNumber: string;
  customCodeEnabled: boolean;
  counts: {
    sites: number;
    contacts: number;
    quotes: number;
    friends: number;
  };
  trend: Array<{ day: string; pv: number; uv: number }>;
  recentVisitors: VisitorRow[];
}

export interface SiteRow {
  id: number;
  name: string;
  subtitle: string;
  description: string;
  url: string;
  icon_url: string;
  beacon_style?: string;
  beacon_color?: string;
  sort_order: number;
  enabled: number;
}

export interface ContactRow {
  id: number;
  label: string;
  value: string;
  url: string;
  icon_type: 'email' | 'qq' | 'wechat' | 'github' | 'bilibili' | 'telegram' | 'link';
  action_type: 'link' | 'copy' | 'copy_and_link' | 'qr';
  qr_url: string;
  sort_order: number;
  enabled: number;
}

export interface QuoteRow {
  id: number;
  content: string;
  author: string;
  enabled: number;
}

export interface LifestyleRow {
  id: number;
  kind: 'routine' | 'interest';
  label: string;
  detail: string;
  pct: number;
  sort_order: number;
  enabled: number;
}

export interface FriendRow {
  id: number;
  name: string;
  description: string;
  url: string;
  avatar_url: string;
  contact: string;
  sort_order: number;
  enabled: number;
}

export interface SponsorRow {
  id: number;
  name: string;
  amount: string;
  message: string;
  avatar_url: string;
  created_at: string;
}

export interface ActRow {
  key: ActKey;
  sort_order: number;
  name: string;
  lockEnabled: boolean;
  enabled: number;
  headline: string;
  subcopy: string;
  lighting_mood: string;
}

export interface VisitorRow {
  ip: string;
  visit_count: number;
  last_os: string;
  last_path: string;
  last_ua: string;
  first_seen: number;
  last_seen: number;
}

export interface BannedIpRow {
  ip: string;
  reason: string;
  expires_at: number;
  created_at: number;
}

export interface VisitorsPayload {
  visitors: VisitorRow[];
  banned: BannedIpRow[];
  rateLimit: {
    windowSec: number;
    maxVisits: number;
    banSec: number;
  };
}
