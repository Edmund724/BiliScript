interface ImportMeta {
  readonly dirname: string;
}

declare module "node:buffer" {
  export interface Buffer extends Uint8Array {
    writeUInt16LE(value: number, offset: number): number;
    writeUInt32LE(value: number, offset: number): number;
  }
  export const Buffer: {
    alloc(size: number): Buffer;
    from(input: string, encoding?: "utf8"): Buffer;
    from(input: readonly number[]): Buffer;
    concat(parts: readonly Uint8Array[]): Buffer;
    isBuffer(value: unknown): value is Buffer;
  };
}

declare module "node:zlib" {
  export function crc32(data: Uint8Array): number;
  export function deflateRawSync(data: Uint8Array): import("node:buffer").Buffer;
}

declare module "node:crypto" {
  interface Hash {
    update(data: string | Uint8Array): this;
    digest(encoding: "hex" | "base64"): string;
  }
  export function createHash(algorithm: string): Hash;
}

declare module "node:fs" {
  import type { Buffer } from "node:buffer";
  export interface Dirent {
    name: string;
    isDirectory(): boolean;
  }
  export function readFileSync(path: string, options?: { encoding?: null } | null): Buffer;
  export function readFileSync(path: string, options: { encoding: string } | string): string;
  export function readFileSync(
    path: string,
    options?: { encoding?: string | null } | string | null
  ): string | Buffer;
  export function readdirSync(path: string): string[];
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
  export function statSync(path: string): { isDirectory(): boolean };
  export function existsSync(path: string): boolean;
  export function writeFileSync(path: string, data: string | Uint8Array, encoding?: "utf8"): void;
  export function copyFileSync(src: string, dest: string): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(
    path: string,
    options?: { recursive?: boolean; force?: boolean; maxRetries?: number }
  ): void;
}

declare module "node:path" {
  export function resolve(...paths: string[]): string;
  export function join(...paths: string[]): string;
  export function dirname(path: string): string;
  export function relative(from: string, to: string): string;
  export const sep: string;
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare module "node:child_process" {
  export interface SpawnSyncResult {
    status: number | null;
    stdout: string;
    stderr: string;
  }
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { cwd?: string; encoding: "utf8"; env?: Record<string, string | undefined>; windowsHide?: boolean }
  ): SpawnSyncResult;
  type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void;
  export function execFile(
    command: string,
    args: readonly string[],
    callback: ExecFileCallback
  ): PipedChildProcess;
  export function execFile(
    command: string,
    args: readonly string[],
    options: { env: Record<string, string | undefined> },
    callback: ExecFileCallback
  ): PipedChildProcess;
}

declare module "node:util" {
  export function promisify(fn: typeof import("node:child_process").execFile): (
    command: string, args: readonly string[]
  ) => Promise<{ stdout: string; stderr: string }>;
}

declare const process: {
  readonly pid: number;
  cwd(): string;
  execPath: string;
  env: Record<string, string | undefined>;
  kill(pid: number, signal?: string | number): boolean;
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
};
