export const captionStyles = `
.biliscript-live-caption-controls, .biliscript-live-caption-stage {
  --lc-fg: rgb(var(--biliscript-primitive-color-white-rgb, 255,255,255));
  --lc-bg: rgb(var(--biliscript-primitive-color-slate-900-rgb, 15,23,42));
  --lc-accent: var(--bpx-primary-color, rgb(var(--biliscript-primitive-color-blue-500-rgb, 0,140,255)));
  --lc-hover: color-mix(in srgb, var(--lc-fg) 16%, transparent);
  --lc-size: var(--biliscript-font-size-md, 14px);
  --lc-corner: var(--biliscript-radius-xs, var(--biliscript-primitive-radius-4, 4px));
  color: var(--lc-fg);
  font: 500 var(--lc-size)/1.4 var(--biliscript-font-family, system-ui, sans-serif);
  user-select: none;
}
.biliscript-live-caption-controls {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
}
:is(.biliscript-live-caption-controls,.biliscript-live-caption-stage) button {
  appearance: none;
  display: inline-block;
  box-sizing: border-box;
  margin: 0;
  padding: 0 6px;
  min-width: 32px;
  min-height: 32px;
  border: none;
  border-radius: var(--lc-corner);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
:is(.biliscript-live-caption-controls,.biliscript-live-caption-stage) button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}
:is(.biliscript-live-caption-controls,.biliscript-live-caption-stage) button:hover {
  background: var(--lc-hover);
}
.biliscript-live-caption-controls button[aria-pressed=true] {
  color: var(--lc-accent);
  text-decoration: underline;
  text-underline-offset: 4px;
}
.biliscript-live-caption-options {
  position: absolute;
  bottom: 100%;
  right: 0;
  padding: 4px;
  display: none;
  background: var(--lc-bg);
  border-radius: var(--lc-corner);
  align-items: center;
  white-space: nowrap;
}
.biliscript-live-caption-controls:not([data-dismissed]):is(:hover,:has(:focus-visible),:has(.biliscript-live-caption-options:focus-within)) .biliscript-live-caption-options {
  display: flex;
}
.biliscript-live-caption-stage {
  position: absolute;
  inset: 8px 8px min(15%, 55px);
  z-index: 60;
  container-type: size;
  pointer-events: none;
}
.biliscript-live-caption-overlay {
  --lc-opacity: 72%;
  --lc-font: clamp(16px,2.3cqw,38px);
  --lc-x: 50%;
  --lc-y: 98%;
  position: absolute;
  left: var(--lc-x);
  top: var(--lc-y);
  transform: translate(calc(-1 * var(--lc-x)),calc(-1 * var(--lc-y)));
  border-radius: var(--lc-corner);
  background: color-mix(in srgb, var(--lc-bg) var(--lc-opacity), transparent);
  pointer-events: auto;
  text-align: center;
  width: max-content;
  max-width: 92%;
  max-height: 100%;
  overflow: auto;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.biliscript-live-caption-overlay[data-solid], .biliscript-live-caption-overlay[data-reduced] {
  --lc-opacity: 100%;
}
.biliscript-live-caption-stage .biliscript-live-caption-text {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  width: 100%;
  font-size: calc(var(--lc-font) * var(--lc-scale, 1));
  cursor: grab;
  touch-action: none;
  white-space: pre-line;
  overflow-wrap: anywhere;
  padding: .22em .65em;
}
.biliscript-live-caption-text:active { cursor: grabbing; }
.biliscript-live-caption-text span {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  max-height: 2.8em;
  overflow: hidden;
}
.biliscript-live-caption-history {
  max-height: 48cqh;
  min-width: min(26em,80cqw);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  text-align: left;
  white-space: pre-line;
  overflow-wrap: anywhere;
  line-height: 1.8;
  padding: .5em 1em;
  border-bottom: 1px solid var(--lc-hover);
}
.biliscript-live-caption-source {
  padding: 2px 10px;
  font-size: .78em;
  opacity: .72;
  text-align: left;
  white-space: nowrap;
}
.biliscript-live-caption-notice {
  padding: 6px 12px;
  line-height: 1.6;
}
.biliscript-live-caption-notice[data-error=true] {
  color: rgb(var(--biliscript-primitive-color-red-300-rgb, 252,165,165));
}
.biliscript-live-caption-stage :is(.biliscript-live-caption-download,.biliscript-live-caption-retry,.biliscript-live-caption-switch) {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.biliscript-live-caption-stage [hidden] { display: none !important; }
@media (pointer: coarse) {
  :is(.biliscript-live-caption-controls,.biliscript-live-caption-stage) button { min-height:44px; min-width:44px; }
}
@media (prefers-reduced-transparency: reduce) {
  .biliscript-live-caption-overlay { --lc-opacity: 100%; }
}
@media (forced-colors: active) {
  .biliscript-live-caption-overlay,.biliscript-live-caption-options { background: Canvas; color: CanvasText; border: 1px solid CanvasText; }
}
`;
