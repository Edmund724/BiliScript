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
  export function spawn(
    command: string,
    args?: readonly string[],
    options?: {
      stdio?: string | readonly string[];
      windowsHide?: boolean;
      env?: Record<string, string | undefined>;
      cwd?: string;
    }
  ): SpawnedChildProcess;
}

declare module "node:http" {
  export interface IncomingMessage {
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
    listen(port: number, host: string, callback: () => void): void;
    address(): string | { port: number } | null;
    close(callback: () => void): void;
    on(event: string, listener: (...args: never[]) => void): this;
    once(event: string, listener: (...args: never[]) => void): this;
  }
  export function createServer(
    listener: (req: IncomingMessage, res: ServerResponse) => void
  ): Server;
}
