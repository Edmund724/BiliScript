import { BILISCRIPT_FONT_MONO, BILISCRIPT_FONT_SANS } from "@biliscript/core/shared/font-tokens";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { WIDGET_SANDBOX_BASE_CSS, WIDGET_SANDBOX_BOOTSTRAP_JS } from "./widget-sandbox-runtime.mjs";

export { WIDGET_SANDBOX_BOOTSTRAP_JS };

export const WIDGET_SANDBOX_META_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; object-src 'none'; media-src 'none'; frame-src 'none'; child-src 'none'; base-uri 'none'; form-action 'none'";

export const WIDGET_SANDBOX_CSS =
  `:root{color-scheme:light;--biliscript-primitive-font-size-12:12px;--biliscript-primitive-font-size-14:14px;--biliscript-primitive-font-size-16:16px;--biliscript-primitive-font-size-18:18px;--biliscript-primitive-font-size-20:20px;--detail:4px;--related:8px;--item:12px;--biliscript-radius-xs:4px;--biliscript-radius-sm:8px;--biliscript-radius-md:12px;--biliscript-radius-lg:16px;--biliscript-radius-pill:999px;--biliscript-radius-circle:50%;--biliscript-corner-shape:superellipse(1.25);--card-border:var(--border);--background:oklch(0.985 0.002 255);--card:oklch(0.946 0.005 255);--border:oklch(0.205 0.010 255 / 0.11);--foreground:oklch(0.205 0.010 255);--muted-foreground:oklch(0.440 0.012 255);--primary:oklch(0.544 0.186 256);--primary-foreground:oklch(1 0 0);--success:oklch(0.495 0.130 148);--warning:oklch(0.528 0.110 68);--error:oklch(0.525 0.185 27);--font-sans:${BILISCRIPT_FONT_SANS};--font-mono:${BILISCRIPT_FONT_MONO};--chart-1:oklch(0.625 0.175 258);--chart-2:oklch(0.495 0.130 148);--chart-3:oklch(0.528 0.110 68);--chart-4:oklch(0.610 0.145 302);--chart-5:oklch(0.625 0.145 14);--chart-6:oklch(0.605 0.185 8)}:root.dark,:root[data-theme='dark']{color-scheme:dark;--background:oklch(0.180 0.008 255);--card:oklch(0.222 0.009 255);--border:oklch(0.942 0.005 255 / 0.12);--foreground:oklch(0.942 0.005 255);--muted-foreground:oklch(0.755 0.010 255);--primary:oklch(0.6824 0.1717 252.91);--primary-foreground:oklch(0.180 0.008 255);--success:oklch(0.720 0.140 148);--warning:oklch(0.765 0.155 72);--error:oklch(0.680 0.175 24);--chart-1:oklch(0.700 0.155 258);--chart-2:oklch(0.720 0.140 148);--chart-3:oklch(0.885 0.130 92);--chart-4:oklch(0.705 0.180 296);--chart-5:oklch(0.725 0.130 22);--chart-6:oklch(0.680 0.175 24)}:root[data-palette='editorial']{--background:oklch(0.982 0.005 95);--card:oklch(0.948 0.011 95);--border:oklch(0.191 0.002 107 / 0.09);--foreground:oklch(0.191 0.002 107);--muted-foreground:oklch(0.405 0.007 95);--primary:oklch(0.564 0.140 38);--success:oklch(0.495 0.055 150)}:root.dark[data-palette='editorial'],:root[data-theme='dark'][data-palette='editorial']{--background:oklch(0.268 0.004 107);--card:oklch(0.308 0.004 107);--border:oklch(0.948 0.011 95 / 0.11);--foreground:oklch(0.948 0.011 95);--muted-foreground:oklch(0.807 0.014 97);--primary:oklch(0.718 0.121 39);--primary-foreground:oklch(0.268 0.004 107);--success:oklch(0.720 0.051 150);--error:oklch(0.700 0.170 22)}@supports not (corner-shape: superellipse(1.25)){:root{--biliscript-radius-xs:calc(4px * 0.86);--biliscript-radius-sm:calc(8px * 0.86);--biliscript-radius-md:calc(12px * 0.86);--biliscript-radius-lg:calc(16px * 0.86)}}` + WIDGET_SANDBOX_BASE_CSS;

export function buildWidgetSandboxDocument(widgetId = ""): string {
  const idAttr = widgetId ? ` data-widget-id="${escapeHtml(widgetId)}"` : "";
  return (
    `<!doctype html><html lang="zh-CN"${idAttr}><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${WIDGET_SANDBOX_META_CSP}">` +
    `<style>${WIDGET_SANDBOX_CSS}</style></head>` +
    `<body><div id="root"></div><script>${WIDGET_SANDBOX_BOOTSTRAP_JS}</script></body></html>`
  );
}
