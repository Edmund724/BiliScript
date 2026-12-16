import { renderIconSvg, type RenderUiIconOptions } from "./icon-svg.js";
import { UI_ICON_PATHS, type UiIconName } from "./ui-icons.generated.js";

export { UI_ICON_STROKE_WIDTH, type RenderUiIconOptions } from "./icon-svg.js";
export { UI_ICON_PATHS, type UiIconName };

let iconSequence = 0;

export function renderUiIcon(name: UiIconName, options: RenderUiIconOptions = {}): string {
  const paths = UI_ICON_PATHS[name];
  if (!paths.includes('id="')) return renderIconSvg(paths, options);
  const prefix = `biliscript-icon-${++iconSequence}-`;
  return renderIconSvg(paths.replace(/id="|url\(#/g, `$&${prefix}`), options);
}
