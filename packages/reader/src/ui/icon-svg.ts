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

function decorativeSvg(attributes: string, paths: string): string {
  return `<svg${attributes} focusable="false" aria-hidden="true">${paths}</svg>`;
}

const BRAND_PATH = "M36.9898 71.8771C36.9898 62.4622 41.6973 56.9702 51.1121 55.4011C78.5721 50.6937 106.032 57.7548 128 73.4462C149.968 57.7548 177.4279 50.6937 204.8879 55.4011C214.3027 56.9702 219.0102 62.4622 219.0102 71.8771V168.3792C219.0102 180.9324 212.7336 187.2089 200.1805 186.4243C175.0742 184.8552 156.2445 188.7781 138.1994 198.9775C130.9814 203.0572 125.0186 203.0572 117.8006 198.9775C99.7555 188.7781 80.9258 184.8552 55.8195 186.4243C43.2664 187.2089 36.9898 180.9324 36.9898 168.3792ZM98.406 104.7349C98.406 91.7424 107.0677 85.968 118.6165 91.7424C138.1053 101.4868 148.9323 107.6221 166.2556 119.171C176.3609 125.9026 176.3609 135.5371 166.2556 142.2687C148.9323 153.8176 138.1053 159.9529 118.6165 169.6973C107.0677 175.4717 98.406 169.6973 98.406 156.7048Z";
let brandSequence = 0;

export function renderBrandMark(variant: "sidebar" | "chat"): string {
  if (variant === "chat") {
    return decorativeSvg(' viewBox="0 0 256 256"', `<defs><linearGradient id="biliscript-hero-g" x1="0" y1="0" x2="1" y2="1"><stop class="chat-hero-stop-start" offset="0"/><stop class="chat-hero-stop-mid" offset=".52"/><stop class="chat-hero-stop-end" offset="1"/></linearGradient></defs><path fill="url(#biliscript-hero-g)" fill-rule="evenodd" d="${BRAND_PATH}"/>`);
  }
  const prefix = `biliscript-sidebar-brand-${++brandSequence}-`;
  return decorativeSvg(
    ' class="biliscript-sidebar-logo brand-logo" width="26" height="22" viewBox="38 51 180 152"',
    `<defs><linearGradient id="${prefix}left" x2="0" y2="1"><stop offset="0" stop-color="#80C3FF"/><stop offset="1" stop-color="#53A5FC"/></linearGradient><linearGradient id="${prefix}right" x2="0" y2="1"><stop offset="0" stop-color="#49A3FF"/><stop offset="1" stop-color="#247FF1"/></linearGradient><clipPath id="${prefix}fold"><rect x="128" width="128" height="256"/></clipPath><path id="${prefix}book" fill-rule="evenodd" d="${BRAND_PATH}"/></defs><g transform="translate(128 128) scale(0.9375) translate(-128 -128)"><use href="#${prefix}book" fill="url(#${prefix}left)"/><use href="#${prefix}book" fill="url(#${prefix}right)" clip-path="url(#${prefix}fold)"/></g>`
  );
}

export function renderIconSvg(paths: string, options: RenderUiIconOptions): string {
  const classAttr = options.className ? ` class="${options.className}"` : "";
  const sizeAttr = typeof options.size === "number" ? ` width="${options.size}" height="${options.size}"` : "";
  const fill = options.fill ?? "none";
  const strokeWidth = options.strokeWidth ?? UI_ICON_STROKE_WIDTH;
  return decorativeSvg(`${classAttr} viewBox="0 0 24 24"${sizeAttr} fill="${fill}" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"`, paths);
}

export function renderPlayerIcon(name: keyof typeof PLAYER_ICON_PATHS, options: RenderUiIconOptions): string {
  return renderIconSvg(PLAYER_ICON_PATHS[name], options);
}
