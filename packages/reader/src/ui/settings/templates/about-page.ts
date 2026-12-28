import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { getAboutPayload } from "@biliscript/core/shared/about";
import { SETTINGS_PANEL_DOM_IDS } from "../dom-ids.js";
import { renderUiIcon } from "../../icon-registry.js";
import { CHEVRON_DOWN_SVG, EXTERNAL_LINK_SVG } from "./shell-and-root.js";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildAboutPageHtml(): string {
  const ids = SETTINGS_PANEL_DOM_IDS;
  const about = getAboutPayload("extension");

  const linksHtml = about.links
    .map(
      (link) => `          <a
            class="biliscript-set-row biliscript-action-entry-row biliscript-about-link-row"
            href="${escapeHtml(link.url)}"
            target="_blank"
            rel="noopener noreferrer"
            data-about-link="${escapeHtml(link.id)}"
            data-search-ignore="true"
          >
            <span class="biliscript-entry-copy">
              <span class="biliscript-set-label">${escapeHtml(link.label)}</span>
              <span class="biliscript-entry-subtitle">${escapeHtml(link.subtitle)}</span>
            </span>
            <span class="biliscript-entry-summary">
              ${EXTERNAL_LINK_SVG}
            </span>
          </a>`
    )
    .join("\n");

  const attributionsHtml = about.attributions
    .map(
      (item) => `                    <li class="biliscript-about-attribution-item">
                      <a
                        class="biliscript-about-inline-link"
                        href="${escapeHtml(item.url)}"
                        target="_blank"
                        rel="noopener noreferrer"
                      >${escapeHtml(item.name)}</a>
                      <span class="biliscript-about-attribution-role">${escapeHtml(item.role)}</span>
                    </li>`
    )
    .join("\n");

  const disclaimersHtml = about.disclaimers
    .map(
      (item) => `          <div class="biliscript-about-disclaimer-item">
            <div class="biliscript-about-disclaimer-title">${escapeHtml(item.title)}</div>
            <p class="biliscript-about-disclaimer-body">${escapeHtml(item.body)}</p>
          </div>`
    )
    .join("\n");

  return `    <div id="${ids.subpageAbout}" class="biliscript-settings-view" hidden>
      <section class="biliscript-set-group" data-settings-section="about-brand">
        <div class="biliscript-set-card">
          <div class="biliscript-about-brand-row">
            <span class="biliscript-about-brand-badge" aria-hidden="true"></span>
            <div class="biliscript-about-brand-copy">
              <div class="biliscript-about-brand-title">${escapeHtml(about.appName)}</div>
              <div class="biliscript-about-brand-tagline">${escapeHtml(about.tagline)}</div>
            </div>
          </div>
          <div class="biliscript-about-actions">
            <button
              id="${ids.aboutCopyVersionBtn}"
              type="button"
              data-setting-key="about.copyVersion"
              class="biliscript-about-version-btn"
              title="点击复制版本与环境信息"
              aria-label="复制版本与环境信息"
            >
              ${renderUiIcon("copy", { size: 18 })}
              <span id="${ids.aboutVersionValue}" class="biliscript-about-version-num">v${escapeHtml(BILISCRIPT_VERSION)}</span>
            </button>
            <button
              id="${ids.aboutCheckUpdateBtn}"
              type="button"
              data-setting-key="about.checkUpdate"
              class="biliscript-about-check-btn"
            >检查更新</button>
          </div>

          <div
            id="${ids.aboutUpdateFeedback}"
            class="biliscript-about-update-feedback"
            role="status"
            aria-live="polite"
            hidden
          ></div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="about-links">
        <div class="biliscript-set-h">相关链接</div>
        <div class="biliscript-set-card">
${linksHtml}
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="about-license">
        <div class="biliscript-set-card biliscript-set-collapsible" data-settings-collapsible="about-license" data-expanded="false">
          <button
            id="${ids.aboutLicenseToggle}"
            type="button"
            data-setting-key="about.license"
            class="biliscript-set-row biliscript-collapsible-trigger"
            aria-expanded="false"
            aria-controls="${ids.aboutLicenseBody}"
          >
            <span class="biliscript-set-label">项目许可与第三方声明</span>
            <span class="biliscript-entry-summary">
              <span id="${ids.aboutLicenseStatus}" class="biliscript-entry-summary-text biliscript-collapsible-status" data-modified="false">MITNC-1.0</span>
              ${CHEVRON_DOWN_SVG}
            </span>
          </button>
          <div
            id="${ids.aboutLicenseBody}"
            class="biliscript-collapsible-body biliscript-collapsible-shell"
            role="region"
            aria-labelledby="${ids.aboutLicenseToggle}"
            aria-hidden="true"
            data-expanded="false"
            data-collapsible-state="collapsed"
            inert
          >
            <div class="biliscript-collapsible-inner">
              <div class="biliscript-collapsible-content biliscript-about-license-content" data-search-ignore="true">
                <button id="${ids.openThirdPartyNoticesBtn}" class="biliscript-about-inline-link" type="button" data-search-ignore="true">查看第三方许可与声明 ${EXTERNAL_LINK_SVG}</button>
                <div class="biliscript-about-subheading">开源致谢</div>
                <ul class="biliscript-about-attributions">
${attributionsHtml}
                </ul>
                <div class="biliscript-about-subheading">${escapeHtml(about.licenseName)}</div>
                <pre class="biliscript-about-license-pre">${escapeHtml(about.licenseText)}</pre>
                <div class="biliscript-collapsible-footer">
                  <a
                    class="biliscript-about-inline-link"
                    href="${escapeHtml(about.licenseUrl)}"
                    target="_blank"
                    rel="noopener noreferrer"
                  >查看 GitHub 仓库当前许可（可能与此版本不同）</a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="biliscript-set-group" data-settings-section="about-disclaimer">
        <div class="biliscript-set-h">免责声明</div>
        <div class="biliscript-set-card biliscript-about-disclaimer-card">
${disclaimersHtml}
        </div>
      </section>
    </div>`;
}
