// Minimal Node.js >=22.13 ambient declarations for `tsc --checkJs` on server/db.mjs
declare module 'node:fs' {
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function existsSync(path: string): boolean;
  export function copyFileSync(src: string, dest: string): void;
  export function statSync(path: string): { size: number };
  const fsDefault: {
    mkdirSync: typeof mkdirSync;
    existsSync: typeof existsSync;
    copyFileSync: typeof copyFileSync;
    statSync: typeof statSync;
  };
  export default fsDefault;
}

declare module 'node:path' {
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  const pathDefault: {
    join: typeof join;
    resolve: typeof resolve;
  };
  export default pathDefault;
}

declare module 'node:crypto' {
  export function randomBytes(size: number): Uint8Array & { toString(encoding: 'hex' | 'base64'): string };
  export function scryptSync(password: string, salt: string, keylen: number): Uint8Array & { toString(encoding: 'hex'): string };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  const cryptoDefault: {
    randomBytes: typeof randomBytes;
    scryptSync: typeof scryptSync;
    timingSafeEqual: typeof timingSafeEqual;
  };
  export default cryptoDefault;
}

declare module 'node:sqlite' {
  export interface StatementResult {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }
  export interface StatementSync {
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
    run(...params: unknown[]): StatementResult;
  }
  export class DatabaseSync {
    constructor(location: string, options?: { readOnly?: boolean });
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}

declare const Buffer: {
  from(input: string, encoding?: string): Uint8Array;
};

declare const process: {
  env: Record<string, string | undefined>;
};

declare class URL {
  constructor(url: string, base?: string);
  host: string;
  hostname: string;
  protocol: string;
  href: string;
}

declare const console: {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
};
