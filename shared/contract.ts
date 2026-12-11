export const PUBLIC_PAYLOAD_VERSION = 2 as const;

export type QualityCap = 'auto' | 'high' | 'low' | 'static';
export type ActKey = 'a1' | 'a2' | 'a3' | 'a4' | 'a5';
export type BeaconStyle = 'stone' | 'bronze' | 'observatory';
export type BeaconColor = 'amber' | 'azure' | 'ivory' | 'cinnabar';
export type ContactIconType =
  | 'email'
  | 'qq'
  | 'wechat'
  | 'github'
  | 'bilibili'
  | 'telegram'
  | 'link';
export type ContactActionType = 'link' | 'copy' | 'copy_and_link' | 'qr';

export interface ActCopy {
  key: ActKey;
  enabled: boolean;
  headline: string;
  subcopy: string;
  lightingMood: string;
}

export interface PublicSite {
  id: number;
  name: string;
  host: string;
  description: string;
  url: string;
  iconUrl: string;
  beaconStyle: BeaconStyle;
  beaconColor: BeaconColor;
}

export interface PublicContact {
  id: number;
  label: string;
  value: string;
  url: string;
  iconType: ContactIconType;
  actionType: ContactActionType;
  qrUrl: string;
}

export interface LifeItem {
  id: number;
  label: string;
  detail: string;
  pct: number;
}

export interface PublicFriend {
  id: number;
  name: string;
  description: string;
  url: string;
  avatarUrl: string;
}

export interface PublicSponsor {
  id: number;
  name: string;
  amount: string;
  message: string;
  avatarUrl: string;
  createdAt: string;
}

export interface PublicQuote {
  id: number;
  content: string;
  author: string;
}

export interface PublicPayload {
  version: typeof PUBLIC_PAYLOAD_VERSION;
  site: {
    title: string;
    subtitle: string;
    description: string;
    keywords: string;
    faviconUrl: string;
    enabled: boolean;
    maintenanceNotice: string;
    copyrightHolder: string;
    launchDate: string;
    icpNumber: string;
    icpUrl: string;
    policeNumber: string;
    policeCode: string;
    qualityCap: QualityCap;
    loaderEnabled: boolean;
  };
  profile: {
    name: string;
    enName: string;
    coverTitle: string;
    avatarUrl: string;
    mottos: string[];
    aboutTitle: string;
    aboutContent: string;
    location: string;
    roleLine: string;
  };
  modules: {
    about: boolean;
    quote: boolean;
    sites: boolean;
    lifestyle: boolean;
    friends: boolean;
    sponsor: boolean;
    customCode: boolean;
  };
  headings: {
    sitesTitle: string;
    sitesSubtitle: string;
    lifestyleTitle: string;
    lifestyleSubtitle: string;
    friendsTitle: string;
    contactTitle: string;
    contactSubtitle: string;
    sponsorTitle: string;
    sponsorDesc: string;
    sponsorQrUrl: string;
  };
  acts: ActCopy[];
  sites: PublicSite[];
  contacts: PublicContact[];
  quote: PublicQuote;
  quoteCount: number;
  lifestyle: {
    routines: LifeItem[];
    interests: LifeItem[];
  };
  friends: PublicFriend[];
  sponsors: PublicSponsor[];
}
