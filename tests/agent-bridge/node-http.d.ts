declare module "node:fs" {
  export function chmodSync(path: string, mode: number): void;
}

declare module "node:child_process" {
  export interface SpawnedChildProcess {
    readonly pid?: number;
    readonly exitCode: number | null;
    kill(signal?: string | number): boolean;
    once(event: "exit", listener: (code: number | null, signal: string | null) => void): this;
    once(event: string, listener: (...args: unknown[]) => void): this;
  }
  interface OutputStream {
    on(event: "data", listener: (chunk: Uint8Array) => void): this;
  }
  export interface PipedChildProcess extends SpawnedChildProcess {
    readonly stdin: { write(data: string): boolean; end(): void };
    readonly stdout: OutputStream;
    readonly stderr: OutputStream;
  }
  interface SpawnOptions {
    windowsHide?: boolean;
    env?: Record<string, string | undefined>;
    cwd?: string;
  }
  export function spawn(
    command: string,
    args?: readonly string[],
    options?: SpawnOptions & { stdio?: "pipe" }
  ): PipedChildProcess;
  export function spawn(
    command: string,
    args: readonly string[],
    options: SpawnOptions & { stdio: readonly ["ignore", "pipe", "pipe"] }
  ): Omit<PipedChildProcess, "stdin"> & { stdin: null };
  export function spawn(
    command: string,
    args: readonly string[],
    options: SpawnOptions & { stdio: string | readonly string[] }
  ): SpawnedChildProcess;
}

declare module "node:net" {
  export interface Socket {
    write(data: string | Uint8Array): boolean;
    destroy(): this;
    on(event: "close", listener: () => void): this;
  }
}

declare module "node:http" {
  export interface IncomingMessage {
    statusCode?: number;
    url?: string;
    method?: string;
    headers: Record<string, string | string[] | undefined>;
    setEncoding(encoding: string): void;
    on(event: "data", listener: (chunk: string) => void): this;
    on(event: "end" | "close", listener: () => void): this;
  }
  export interface ServerResponse {
    writeHead(statusCode: number, headers?: Record<string, string>): void;
    write(chunk: string): boolean;
    end(data?: string): void;
  }
  export interface Server {
    readonly listening: boolean;
    listen(port: number, host: string, callback: () => void): void;
    address(): string | { port: number } | null;
    close(callback?: () => void): void;
    on(event: "upgrade", listener: (request: IncomingMessage, socket: import("node:net").Socket, head: Uint8Array) => void): this;
    on(event: string, listener: (...args: never[]) => void): this;
    once(event: string, listener: (...args: never[]) => void): this;
  }
  export function createServer(
    listener?: (req: IncomingMessage, res: ServerResponse) => void
  ): Server;
  export function get(url: string, listener: (res: IncomingMessage) => void): {
    once(event: "error", listener: (err: Error) => void): void;
  };
}
