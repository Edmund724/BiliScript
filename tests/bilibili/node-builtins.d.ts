declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): URL;
}
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
}
