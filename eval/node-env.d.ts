declare module "node:fs" {
  export function writeFileSync(path: string, data: string, encoding: string): void;
}

declare module "node:process" {
  export const argv: string[];
  export const env: Record<string, string | undefined>;
  export function exit(code?: number): never;
}
