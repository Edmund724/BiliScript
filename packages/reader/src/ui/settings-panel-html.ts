import { SETTINGS_PANEL_DOM_IDS, type SettingsPanelDomId } from "./settings/dom-ids.js";
import { buildContentPagesHtml } from "./settings/templates/content-pages.js";
import { buildProvidersPagesHtml } from "./settings/templates/providers-pages.js";
import {
  buildSettingsActionsHtml,
  buildSettingsNavBarHtml,
  buildSettingsRootViewHtml
} from "./settings/templates/shell-and-root.js";
import { buildSettingsSearchHtml } from "./settings/templates/shell-and-root.js";
import { buildAboutPageHtml } from "./settings/templates/about-page.js";
import { buildSystemPagesHtml } from "./settings/templates/system-pages.js";

export { SETTINGS_PANEL_DOM_IDS, type SettingsPanelDomId };

export function buildSettingsHtml(
  shortcuts: string,
  buildChatDisplayRow: Parameters<typeof buildSystemPagesHtml>[1]
): string {
  return (
    "\n" +
    [
      buildSettingsNavBarHtml(),
      buildSettingsRootViewHtml(),
      buildSettingsSearchHtml(),
      buildProvidersPagesHtml(),
      buildContentPagesHtml(),
      buildSystemPagesHtml(shortcuts, buildChatDisplayRow),
      buildAboutPageHtml(),
      buildSettingsActionsHtml()
    ].join("\n\n") +
    "\n  "
  );
}
