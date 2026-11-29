declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readdirSync(path: string): string[];
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string;
}

declare module 'node:sqlite' {
  export interface StatementSync {
    get(...params: Array<string | number | null | Uint8Array>): Record<string, unknown> | undefined;
    all(...params: Array<string | number | null | Uint8Array>): Array<Record<string, unknown>>;
    run(...params: Array<string | number | null | Uint8Array>): {
      changes: number | bigint;
      lastInsertRowid: number | bigint;
    };
  }
  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}

declare const process: {
  cwd(): string;
};
