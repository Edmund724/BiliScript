import { PLAYER_ICON_PATHS } from "./player-icons.generated.js";

export const UI_ICON_STROKE_WIDTH = 1.75;

export function line(d: string): string {
  return `<path d="${d}"></path>`;
}

export function solid(d: string): string {
  return `<path d="${d}" fill="currentColor" stroke="none"></path>`;
}

export function masked(index: number, cutout: string, d: string): string {
  return `<defs stroke="none"><mask id="m${index}" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="white"></rect>${cutout}</mask></defs><g mask="url(#m${index})">${line(d)}</g>`;
}

export interface RenderUiIconOptions {
  className?: string;
  size?: number;
  strokeWidth?: number;
  fill?: "none" | "currentColor";
}

export function renderIconSvg(paths: string, options: RenderUiIconOptions): string {
  const classAttr = options.className ? ` class="${options.className}"` : "";
  const sizeAttr = typeof options.size === "number" ? ` width="${options.size}" height="${options.size}"` : "";
  const fill = options.fill ?? "none";
  const strokeWidth = options.strokeWidth ?? UI_ICON_STROKE_WIDTH;
  return `<svg${classAttr} viewBox="0 0 24 24"${sizeAttr} fill="${fill}" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true">${paths}</svg>`;
}

export function renderPlayerIcon(name: keyof typeof PLAYER_ICON_PATHS, options: RenderUiIconOptions): string {
  return renderIconSvg(PLAYER_ICON_PATHS[name], options);
}
