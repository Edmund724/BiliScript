import { CONTROL_ICON_PATHS } from "./control-icons.generated.js";
import { renderIconSvg, type RenderUiIconOptions } from "./icon-svg.js";
import { UI_ICON_PATHS, type UiIconName } from "./ui-icons.generated.js";

export { renderBrandMark, UI_ICON_STROKE_WIDTH, type RenderUiIconOptions } from "./icon-svg.js";
export { CONTROL_ICON_PATHS, UI_ICON_PATHS, type UiIconName };

let iconSequence = 0;

export function renderUiIcon(name: UiIconName, options: RenderUiIconOptions = {}): string {
  return renderPaths(UI_ICON_PATHS[name], options);
}

export function renderControlIcon(name: keyof typeof CONTROL_ICON_PATHS, options: RenderUiIconOptions = {}): string {
  return renderPaths(CONTROL_ICON_PATHS[name], options);
}

function renderPaths(paths: string, options: RenderUiIconOptions): string {
  if (!paths.includes('id="')) return renderIconSvg(paths, options);
  const prefix = `biliscript-icon-${++iconSequence}-`;
  return renderIconSvg(paths.replace(/id="|url\(#/g, `$&${prefix}`), options);
}
