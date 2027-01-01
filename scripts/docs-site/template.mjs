export const REPO_URL = "https://github.com/Edmund724/BiliScript";
export const REPO_BLOB_BASE = `${REPO_URL}/blob/main/`;
export const CHROME_STORE_URL =
  "https://chromewebstore.google.com/detail/phffdhelmfigcncecodfdjhlocbeommh";
export const EDGE_STORE_URL =
  "https://microsoftedge.microsoft.com/addons/detail/nhjeecahklhcjknimgapihnjbeiolpmn";
export const FIREFOX_AMO_URL =
  "https://addons.mozilla.org/zh-CN/firefox/addon/biliscript/";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const CNB_REPO_URL = "https://cnb.cool/Edmund724/BiliScript";
export const CNB_RELEASES_URL = `${CNB_REPO_URL}/-/releases`;
export const DEMO_VIDEO_URL = "https://www.bilibili.com/video/BV1zwWh61E8D";

export const HOME_REFERENCED_ASSETS = [
  "assets/biliscript-logo.svg",
  "assets/android/summary.png",
  "assets/demo-overview.png",
  "assets/demo-subtitle.png",
  "assets/demo-ai-chat.png",
  "assets/demo-generative-ui.png",
  "assets/demo-model-thinking.png"
];

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeAttr(text) {
  return escapeHtml(text);
}

const ICONS = {
  sun: `<svg class="theme-icon-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
  moon: `<svg class="theme-icon-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  menu: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  close: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`,
  github: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/></svg>`,
  copy: `<svg class="icon-copy" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  check: `<svg class="icon-check" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>`,
  play: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
  arrowRight: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  info: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>`,
  send: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
  chevronDown: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  popout: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`,
  settings: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  plus: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  download: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  moreVertical: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>`,
  fileDown: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/></svg>`,
  edit: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  notePen: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  volume: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  arrowUp: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>`,
  arrowDown: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>`
};

const MODEL_LOGOS = {
  modelscope: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" aria-hidden="true"><path fill="#36CED0" d="M 0 7.967 h 2.667 v 2.667 H 0 z M 8 10.633 h 2.667 V 13.3 H 8 z"/><path fill="#624AFF" d="M 0 10.633 h 2.667 V 13.3 H 0 z M 2.667 13.3 h 2.666 v 2.667 H 8 v 2.666 H 2.667 V 13.3 z M 2.667 5.3 H 8 v 2.667 H 5.333 v 2.666 H 2.667 V 5.3 z M 10.667 13.3 h 2.667 v 2.667 h -2.667 z"/><path fill="#36CED0" d="M 24 7.967 h -2.667 v 2.667 H 24 z M 16 10.633 h -2.667 V 13.3 H 16 z"/><path fill="#624AFF" d="M 24 10.633 h -2.667 V 13.3 H 24 z M 21.333 13.3 h -2.666 v 2.667 H 16 v 2.666 h 5.333 V 13.3 z M 21.333 5.3 H 16 v 2.667 h 2.667 v 2.666 h 2.666 V 5.3 z"/></svg>`,
  gemini: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" aria-hidden="true"><defs><linearGradient id="wb-gemini-g" gradientUnits="userSpaceOnUse" x1="7" y1="15.5" x2="11" y2="12"><stop offset="0" stop-color="#08B962"/><stop offset="1" stop-color="#08B962" stop-opacity="0"/></linearGradient><linearGradient id="wb-gemini-r" gradientUnits="userSpaceOnUse" x1="8" y1="5.5" x2="11.5" y2="11"><stop offset="0" stop-color="#F94543"/><stop offset="1" stop-color="#F94543" stop-opacity="0"/></linearGradient><linearGradient id="wb-gemini-y" gradientUnits="userSpaceOnUse" x1="3.5" y1="13.5" x2="17.5" y2="12"><stop offset="0" stop-color="#FABC12"/><stop offset="1" stop-color="#FABC12" stop-opacity="0"/></linearGradient></defs><path fill="#3186FF" d="M 20.616 10.835 a 14.147 14.147 0 0 1 -4.45 -3.001 14.111 14.111 0 0 1 -3.678 -6.452 .503 .503 0 0 0 -.975 0 14.134 14.134 0 0 1 -3.679 6.452 14.155 14.155 0 0 1 -4.45 3.001 c -.65 .28 -1.318 .505 -2.002 .678 a .502 .502 0 0 0 0 .975 c .684 .172 1.35 .397 2.002 .677 a 14.147 14.147 0 0 1 4.45 3.001 14.112 14.112 0 0 1 3.679 6.453 .502 .502 0 0 0 .975 0 c .172 -.685 .397 -1.351 .677 -2.003 a 14.145 14.145 0 0 1 3.001 -4.45 14.113 14.113 0 0 1 6.453 -3.678 .503 .503 0 0 0 0 -.975 13.245 13.245 0 0 1 -2.003 -.678 z"/><path fill="url(#wb-gemini-g)" d="M 20.616 10.835 a 14.147 14.147 0 0 1 -4.45 -3.001 14.111 14.111 0 0 1 -3.678 -6.452 .503 .503 0 0 0 -.975 0 14.134 14.134 0 0 1 -3.679 6.452 14.155 14.155 0 0 1 -4.45 3.001 c -.65 .28 -1.318 .505 -2.002 .678 a .502 .502 0 0 0 0 .975 c .684 .172 1.35 .397 2.002 .677 a 14.147 14.147 0 0 1 4.45 3.001 14.112 14.112 0 0 1 3.679 6.453 .502 .502 0 0 0 .975 0 c .172 -.685 .397 -1.351 .677 -2.003 a 14.145 14.145 0 0 1 3.001 -4.45 14.113 14.113 0 0 1 6.453 -3.678 .503 .503 0 0 0 0 -.975 13.245 13.245 0 0 1 -2.003 -.678 z"/><path fill="url(#wb-gemini-r)" d="M 20.616 10.835 a 14.147 14.147 0 0 1 -4.45 -3.001 14.111 14.111 0 0 1 -3.678 -6.452 .503 .503 0 0 0 -.975 0 14.134 14.134 0 0 1 -3.679 6.452 14.155 14.155 0 0 1 -4.45 3.001 c -.65 .28 -1.318 .505 -2.002 .678 a .502 .502 0 0 0 0 .975 c .684 .172 1.35 .397 2.002 .677 a 14.147 14.147 0 0 1 4.45 3.001 14.112 14.112 0 0 1 3.679 6.453 .502 .502 0 0 0 .975 0 c .172 -.685 .397 -1.351 .677 -2.003 a 14.145 14.145 0 0 1 3.001 -4.45 14.113 14.113 0 0 1 6.453 -3.678 .503 .503 0 0 0 0 -.975 13.245 13.245 0 0 1 -2.003 -.678 z"/><path fill="url(#wb-gemini-y)" d="M 20.616 10.835 a 14.147 14.147 0 0 1 -4.45 -3.001 14.111 14.111 0 0 1 -3.678 -6.452 .503 .503 0 0 0 -.975 0 14.134 14.134 0 0 1 -3.679 6.452 14.155 14.155 0 0 1 -4.45 3.001 c -.65 .28 -1.318 .505 -2.002 .678 a .502 .502 0 0 0 0 .975 c .684 .172 1.35 .397 2.002 .677 a 14.147 14.147 0 0 1 4.45 3.001 14.112 14.112 0 0 1 3.679 6.453 .502 .502 0 0 0 .975 0 c .172 -.685 .397 -1.351 .677 -2.003 a 14.145 14.145 0 0 1 3.001 -4.45 14.113 14.113 0 0 1 6.453 -3.678 .503 .503 0 0 0 0 -.975 13.245 13.245 0 0 1 -2.003 -.678 z"/></svg>`,
  deepseek: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" aria-hidden="true"><path fill="#4D6BFE" d="M 23.748 4.482 c -.254 -.124 -.364 .113 -.512 .234 -.051 .039 -.094 .09 -.137 .136 -.372 .397 -.806 .657 -1.373 .626 -.829 -.046 -1.537 .214 -2.163 .848 -.133 -.782 -.575 -1.248 -1.247 -1.548 -.352 -.156 -.708 -.311 -.955 -.65 -.172 -.241 -.219 -.51 -.305 -.774 -.055 -.16 -.11 -.323 -.293 -.35 -.2 -.031 -.278 .136 -.356 .276 -.313 .572 -.434 1.202 -.422 1.84 .027 1.436 .633 2.58 1.838 3.393 .137 .093 .172 .187 .129 .323 -.082 .28 -.18 .552 -.266 .833 -.055 .179 -.137 .217 -.329 .14 a 5.526 5.526 0 0 1 -1.736 -1.18 c -.857 -.828 -1.631 -1.742 -2.597 -2.458 a 11.365 11.365 0 0 0 -.689 -.471 c -.985 -.957 .13 -1.743 .388 -1.836 .27 -.098 .093 -.432 -.779 -.428 -.872 .004 -1.67 .295 -2.687 .684 a 3.055 3.055 0 0 1 -.465 .137 9.597 9.597 0 0 0 -2.883 -.102 c -1.885 .21 -3.39 1.102 -4.497 2.623 C .082 8.606 -.231 10.684 .152 12.85 c .403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482 -.085 3.133 -.284 4.994 -1.86 .47 .234 .962 .327 1.78 .397 .63 .059 1.236 -.03 1.705 -.128 .735 -.156 .684 -.837 .419 -.961 -2.155 -1.004 -1.682 -.595 -2.113 -.926 1.096 -1.296 2.746 -2.642 3.392 -7.003 .05 -.347 .007 -.565 0 -.845 -.004 -.17 .035 -.237 .23 -.256 a 4.173 4.173 0 0 0 1.545 -.475 c 1.396 -.763 1.96 -2.015 2.093 -3.517 .02 -.23 -.004 -.467 -.247 -.588 z M 11.581 18 c -2.089 -1.642 -3.102 -2.183 -3.52 -2.16 -.392 .024 -.321 .471 -.235 .763 .09 .288 .207 .486 .371 .739 .114 .167 .192 .416 -.113 .603 -.673 .416 -1.842 -.14 -1.897 -.167 -1.361 -.802 -2.5 -1.86 -3.301 -3.307 -.774 -1.393 -1.224 -2.887 -1.298 -4.482 -.02 -.386 .093 -.522 .477 -.592 a 4.696 4.696 0 0 1 1.529 -.039 c 2.132 .312 3.946 1.265 5.468 2.774 .868 .86 1.525 1.887 2.202 2.891 .72 1.066 1.494 2.082 2.48 2.914 .348 .292 .625 .514 .891 .677 -.802 .09 -2.14 .11 -3.054 -.614 z m 1 -6.44 a .306 .306 0 0 1 .415 -.287 .302 .302 0 0 1 .2 .288 .306 .306 0 0 1 -.31 .307 .303 .303 0 0 1 -.304 -.308 z m 3.11 1.596 c -.2 .081 -.399 .151 -.59 .16 a 1.245 1.245 0 0 1 -.798 -.254 c -.274 -.23 -.47 -.358 -.552 -.758 a 1.73 1.73 0 0 1 .016 -.588 c .07 -.327 -.008 -.537 -.239 -.727 -.187 -.156 -.426 -.199 -.688 -.199 a .559 .559 0 0 1 -.254 -.078 c -.11 -.054 -.2 -.19 -.114 -.358 .028 -.054 .16 -.186 .192 -.21 .356 -.202 .767 -.136 1.146 .016 .352 .144 .618 .408 1.001 .782 .391 .451 .462 .576 .685 .914 .176 .265 .336 .537 .445 .848 .067 .195 -.019 .354 -.25 .452 z"/></svg>`
};

export function renderCopyControl(targetId, label) {
  return `<span class="copy-wrap"><button type="button" class="copy-btn" command="--copy" commandfor="${escapeAttr(targetId)}" aria-label="${escapeAttr(label)}">${ICONS.copy}${ICONS.check}</button><span class="copy-tip" role="status"></span></span>`;
}

export function renderCalloutIcon() {
  return ICONS.info;
}

export function androidDownloadUrls(release) {
  const tag = encodeURIComponent(release.tag);
  const asset = encodeURIComponent(release.assetName);
  return {
    cnb: `${CNB_REPO_URL}/-/releases/download/${tag}/${asset}`,
    github: `${RELEASES_URL}/download/${tag}/${asset}`,
    notes: `${CNB_REPO_URL}/-/releases/tag/${tag}`
  };
}

export function renderAndroidHeroLinks(release) {
  const urls = release
    ? androidDownloadUrls(release)
    : { cnb: CNB_RELEASES_URL, github: RELEASES_URL };
  return `<a class="text-link" href="${escapeAttr(urls.cnb)}" target="_blank" rel="noopener noreferrer">安卓 APK（大陆）</a>
            <a class="text-link" href="${escapeAttr(urls.github)}" target="_blank" rel="noopener noreferrer">安卓 APK（GitHub）</a>`;
}

export function renderAndroidDownloadBlock(release) {
  if (!release) {
    return `<div class="android-download">
  <div class="android-download-actions">
    <a class="btn-primary" href="${escapeAttr(CNB_RELEASES_URL)}" target="_blank" rel="noopener noreferrer">安卓 APK（大陆线路）</a>
    <a class="text-link" href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">安卓 APK（GitHub） ${ICONS.arrowRight}</a>
  </div>
  <p class="android-download-meta">arm64-v8a · Android 10 及以上 · 在 Releases 下载 -Android.apk 附件</p>
</div>`;
  }
  const urls = androidDownloadUrls(release);
  return `<div class="android-download">
  <div class="android-download-actions">
    <a class="btn-primary" href="${escapeAttr(urls.cnb)}" target="_blank" rel="noopener noreferrer">下载安卓 APK（大陆线路）</a>
    <a class="text-link" href="${escapeAttr(urls.github)}" target="_blank" rel="noopener noreferrer">GitHub 下载 ${ICONS.arrowRight}</a>
    <a class="text-link" href="${escapeAttr(urls.notes)}" target="_blank" rel="noopener noreferrer">SHA-256 校验值</a>
  </div>
  <p class="android-download-meta">${escapeHtml(release.tag)} · arm64-v8a · Android 10 及以上</p>
</div>`;
}

export function renderIosDownloadBlock(release) {
  if (!release) {
    return `<div class="android-download">
  <div class="android-download-actions">
    <a class="btn-primary" href="${escapeAttr(CNB_RELEASES_URL)}" target="_blank" rel="noopener noreferrer">iOS 未签名包（大陆线路）</a>
    <a class="text-link" href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">GitHub Releases ${ICONS.arrowRight}</a>
  </div>
  <p class="android-download-meta">实验版 · 未签名 IPA（需自签安装）· iOS 18.5+ · 不提供 App Store / TestFlight</p>
</div>`;
  }
  const urls = androidDownloadUrls(release);
  return `<div class="android-download">
  <div class="android-download-actions">
    <a class="btn-primary" href="${escapeAttr(urls.cnb)}" target="_blank" rel="noopener noreferrer">下载 iOS 实验版 IPA（大陆线路）</a>
    <a class="text-link" href="${escapeAttr(urls.github)}" target="_blank" rel="noopener noreferrer">GitHub 下载 ${ICONS.arrowRight}</a>
    <a class="text-link" href="${escapeAttr(urls.notes)}" target="_blank" rel="noopener noreferrer">SHA-256 校验值</a>
  </div>
  <p class="android-download-meta">${escapeHtml(release.tag)} · 实验版 · 未签名 IPA（需自签安装）· iOS 18.5+</p>
</div>`;
}

function renderPaletteSwitch(extraClass = "") {
  const cls = extraClass ? `palette-switch ${extraClass}` : "palette-switch";
  return `<div class="${cls}" role="tablist" aria-label="界面色板" data-seg-group="palette">
    <button type="button" class="palette-btn" role="tab" data-palette-option="flyme" aria-selected="true" tabindex="0">蓝雾</button>
    <button type="button" class="palette-btn" role="tab" data-palette-option="editorial" aria-selected="false" tabindex="-1">刊物</button>
  </div>`;
}

function renderTopHeader({ pages, activeNavOut, siteUrl, basePath }) {
  const logoUrl = `${basePath}assets/biliscript-logo.svg`;
  const homeUrl = siteUrl("index.html");
  const navLinks = pages
    .filter((p) => p.inNav !== false)
    .map((p) => {
      const currentAttr = p.out === activeNavOut ? ' aria-current="page"' : "";
      return `<a href="${escapeAttr(siteUrl(p.out))}"${currentAttr}>${escapeHtml(p.topLabel)}</a>`;
    })
    .join("");

  return `<header class="site-header">
    <div class="site-header-bar">
      <div class="site-header-inner">
        <a class="brand" href="${escapeAttr(homeUrl)}">
          <img src="${escapeAttr(logoUrl)}" width="28" height="28" alt="" />
          <span class="brand-name">BiliScript</span>
        </a>

        <nav class="top-nav" aria-label="站点导航">${navLinks}</nav>

        <div class="header-controls">
          ${renderPaletteSwitch()}
          <button type="button" class="icon-btn" data-theme-toggle aria-label="切换明暗模式" title="切换明暗模式">
            ${ICONS.sun}${ICONS.moon}
          </button>
          <a class="icon-btn" href="${escapeAttr(REPO_URL)}" target="_blank" rel="noopener noreferrer" aria-label="GitHub 仓库" title="GitHub 仓库">
            ${ICONS.github}
          </a>
          <button type="button" class="icon-btn nav-menu-btn" data-drawer-open aria-label="打开导航菜单" aria-expanded="false" aria-controls="mobile-drawer">
            ${ICONS.menu}
          </button>
        </div>
      </div>
    </div>
  </header>`;
}

function renderMobileDrawer({ pages, activeNavOut, siteUrl }) {
  const navLinks = pages
    .filter((p) => p.inNav !== false)
    .map((p) => {
      const currentAttr = p.out === activeNavOut ? ' aria-current="page"' : "";
      return `<a href="${escapeAttr(siteUrl(p.out))}"${currentAttr}>${escapeHtml(p.navTitle)}</a>`;
    })
    .join("");

  return `<dialog id="mobile-drawer" class="mobile-drawer" closedby="any" aria-label="导航菜单">
    <div class="drawer-head">
      <span class="drawer-title">BiliScript</span>
      <button type="button" class="icon-btn" data-drawer-close aria-label="关闭菜单" autofocus>${ICONS.close}</button>
    </div>
    <nav class="drawer-nav" aria-label="移动端导航">${navLinks}</nav>
    <div class="drawer-palette">
      <div class="drawer-section-label">界面色板</div>
      ${renderPaletteSwitch("palette-switch--drawer")}
    </div>
    <div class="drawer-links">
      <a href="${escapeAttr(CHROME_STORE_URL)}" target="_blank" rel="noopener noreferrer">Chrome 应用商店</a>
      <a href="${escapeAttr(EDGE_STORE_URL)}" target="_blank" rel="noopener noreferrer">Edge 应用市场</a>
      <a href="${escapeAttr(FIREFOX_AMO_URL)}" target="_blank" rel="noopener noreferrer">Firefox 附加组件</a>
      <a href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">GitHub Releases</a>
    </div>
  </dialog>`;
}

function renderFooter({ page, version, siteUrl }) {
  const sourceLink = page.out === "index.html"
    ? `<a href="${escapeAttr(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub 仓库</a>`
    : `<a href="${escapeAttr(`${REPO_BLOB_BASE}${page.src}`)}" target="_blank" rel="noopener noreferrer">查看本页源码</a>`;

  return `<footer class="site-footer">
    <div class="site-footer-inner">
      <span>BiliScript v${escapeHtml(version)} · 浏览器扩展与安卓端 · MITNC-1.0</span>
      <div class="site-footer-links">
        <a href="${escapeAttr(siteUrl("docs/android.html"))}">安卓端</a>
        <a href="${escapeAttr(siteUrl("docs/guide.html"))}">配置与排障</a>
        <a href="${escapeAttr(siteUrl("docs/agent-bridge.html"))}">Agent 接入</a>
        <a href="${escapeAttr(siteUrl("privacy.html"))}">隐私政策</a>
        ${sourceLink}
      </div>
    </div>
  </footer>`;
}

function renderInteractiveWorkbench(img) {
  const chapters = [
    {
      time: "0:00",
      pct: "6%",
      title: "长上下文：更大的空间，不等于更好的理解",
      summary: "从上下文窗口的增长谈起，区分单纯的信息容量与真正有效的跨段推理能力。",
      en: "A longer context window expands workspace, not necessarily reasoning accuracy.",
      zh: "真正的进步，不只是模型记住了更多内容，更在于能否保持清晰推理。"
    },
    {
      time: "2:00",
      pct: "28%",
      title: "压缩率与智能：模型为什么必须学会取舍",
      summary: "当关键线索被次要信息稀释，注意力分配、筛选与结构化压缩直接决定回答质量。",
      en: "When key evidence is buried in noise, compression determines reasoning quality.",
      zh: "当关键线索被大量噪声淹没，压缩率与筛选策略直接决定回答上限。"
    },
    {
      time: "4:05",
      pct: "56%",
      title: "证据锚定：让每次总结都能回到原始语境",
      summary: "利用时间戳定位与区间逐字稿回查，避免长视频摘要脱离原片细节产生幻觉。",
      en: "Timestamp anchors let every summary trace straight back to the original transcript.",
      zh: "利用时间戳定位与区间逐字稿回查，让每次总结都能回到原始语境。"
    },
    {
      time: "6:00",
      pct: "82%",
      title: "从阅读到追问：把被动观看变成主动探索",
      summary: "先用章节建立全局骨架，再用原话与笔记沉淀重点，最后围绕疑点连续追问。",
      en: "Build the chapter skeleton first, capture key notes, then ask focused follow-ups.",
      zh: "先通过章节建立全局骨架，再定向精读目标区间逐字稿并持续追问。"
    }
  ];

  const subtitleLines = [
    {
      time: "0:00",
      pct: "6%",
      zh: "真正的进步，不只是模型记住了更多内容。",
      en: "Real progress is not just memorizing more tokens."
    },
    {
      time: "0:04",
      pct: "10%",
      zh: "长上下文给了我们更大的工作空间，但空间越大信息组织越重要。",
      en: "Longer context expands the workspace, making structure even more critical."
    },
    {
      time: "1:36",
      pct: "22%",
      zh: "好的工具应当帮我们找到重点，而不是制造更多噪声。",
      en: "Good tools should surface what matters instead of adding more noise."
    },
    {
      time: "2:00",
      pct: "28%",
      zh: "当关键线索被大量次要内容稀释，压缩率与筛选决定推理质量。",
      en: "When key evidence is buried in noise, compression determines reasoning quality."
    },
    {
      time: "4:05",
      pct: "56%",
      zh: "利用时间戳定位与区间逐字稿回查，让每个观点都能回到原始语境。",
      en: "Timestamp anchors and interval reads bring every claim back to source context."
    },
    {
      time: "6:00",
      pct: "82%",
      zh: "先通过章节建立全局骨架，再定向精读目标区间，在长窗口下仍能保持高位召回。",
      en: "Route by chapters first, then read target intervals to keep high recall at 256K–1M."
    }
  ];

  const chaptersHtml = chapters
    .map(
      (c, idx) => `<button type="button" class="wb-chapter-item${idx === 1 ? " is-active" : ""}" data-wb-seek data-time="${escapeAttr(c.time)}" data-pct="${escapeAttr(c.pct)}" data-en="${escapeAttr(c.en)}" data-zh="${escapeAttr(c.zh)}" data-chapter="${escapeAttr(c.title)}">
        <span class="wb-time-pill">${escapeHtml(c.time)}</span>
        <span class="wb-chapter-copy">
          <span class="wb-chapter-title">${escapeHtml(c.title)}</span>
          <span class="wb-chapter-summary">${escapeHtml(c.summary)}</span>
        </span>
      </button>`
    )
    .join("");

  const subtitlesHtml = subtitleLines
    .map(
      (line, idx) => `<button type="button" class="wb-sub-item${idx === 3 ? " is-active" : ""}" data-wb-seek data-time="${escapeAttr(line.time)}" data-pct="${escapeAttr(line.pct)}" data-en="${escapeAttr(line.en)}" data-zh="${escapeAttr(line.zh)}" data-chapter="${escapeAttr(line.zh)}">
        <span class="wb-sub-time">${escapeHtml(line.time)}</span>
        <span class="wb-sub-copy">
          <span class="wb-sub-zh">${escapeHtml(line.zh)}</span>
          <span class="wb-sub-en">${escapeHtml(line.en)}</span>
        </span>
      </button>`
    )
    .join("");

  const realShots = [
    {
      label: "字幕",
      src: img("demo-subtitle.png"),
      alt: "BiliScript 字幕标签页真机截图",
      caption: "逐句时间轴跟随、搜索过滤与多格式导出"
    },
    {
      label: "概览",
      src: img("demo-overview.png"),
      alt: "BiliScript 概览标签页真机截图",
      caption: "AI 章节分段、原话引用与时间戳跳播"
    },
    {
      label: "AI 对话",
      src: img("demo-ai-chat.png"),
      alt: "BiliScript AI 对话标签页真机截图",
      caption: "围绕当前视频内容的多轮问答与证据溯源"
    },
    {
      label: "交互图解",
      src: img("demo-generative-ui.png"),
      alt: "BiliScript AI 对话交互图解真机截图",
      caption: "对话内直接渲染交互式图解并联动原片时间戳"
    },
    {
      label: "模型与思考强度",
      src: img("demo-model-thinking.png"),
      alt: "BiliScript 模型与思考强度选择弹层真机截图",
      caption: "随时切换模型并调节思考强度"
    }
  ];

  const shotLinksHtml = realShots
    .map(
      (shot) => `<button type="button" class="stage-shot-link" data-lightbox-src="${escapeAttr(shot.src)}" data-lightbox-alt="${escapeAttr(shot.alt)}" data-lightbox-caption="${escapeAttr(shot.caption)}">${escapeHtml(shot.label)}</button>`
    )
    .join("");

  return `<div class="workbench-wrap">
    <div class="workbench" data-wb-site="bilibili">
      <div class="wb-chrome">
        <div class="wb-dots" aria-hidden="true">
          <span></span><span></span><span></span>
        </div>
        <div class="wb-site-switch" role="tablist" aria-label="切换演示站点" data-seg-group="site">
          <button type="button" class="wb-site-btn" role="tab" data-wb-site-btn="bilibili" aria-selected="true" tabindex="0">bilibili.com</button>
          <button type="button" class="wb-site-btn" role="tab" data-wb-site-btn="youtube" aria-selected="false" tabindex="-1">youtube.com</button>
        </div>
        <div class="wb-address" id="wb-address-text">bilibili.com/video/BV1mAam6tEL8</div>
      </div>

      <div class="wb-viewport">
        <div class="wb-host">
          <div class="wb-player">
            <div class="wb-player-screen">
              <div class="wb-player-ambient" aria-hidden="true"></div>
              <div class="wb-player-frame-meta">
                <span id="wb-player-chapter" class="wb-player-chapter">压缩率与智能：模型为什么必须学会取舍</span>
                <span id="wb-player-clock" class="wb-player-clock">2:00 / 7:41</span>
              </div>
              <div class="wb-player-play" aria-hidden="true">${ICONS.play}</div>
              <div class="wb-player-caption" id="wb-player-caption" data-bilingual="true">
                <p id="wb-caption-zh" class="wb-caption-zh">当关键线索被大量噪声淹没，压缩率与筛选策略直接决定回答上限。</p>
                <p id="wb-caption-en" class="wb-caption-en">When key evidence is buried in noise, compression determines reasoning quality.</p>
              </div>
            </div>

            <div class="wb-player-controls">
              <div class="wb-progress-track" aria-hidden="true">
                <div class="wb-progress-fill" id="wb-progress-fill" style="--wb-progress: 28%"></div>
                <span class="wb-chapter-mark" style="--mark-pos: 28%"></span>
                <span class="wb-chapter-mark" style="--mark-pos: 56%"></span>
                <span class="wb-chapter-mark" style="--mark-pos: 82%"></span>
              </div>
              <div class="wb-control-row">
                <span class="wb-control-meta" id="wb-control-site-label">B 站播放器 · 双语字幕叠层</span>
                <button type="button" class="wb-bilingual-btn" id="wb-bilingual-toggle" aria-pressed="true">双语字幕：开</button>
              </div>
            </div>
          </div>

          <div class="wb-video-meta">
            <div class="wb-video-title" id="wb-video-title">AI 与长上下文：为什么更大的窗口仍会遗漏重点，以及章节路由的检索精度</div>
            <div class="wb-video-sub">
              <span id="wb-video-author">复旦赵斌 · 42.7 万次观看</span>
              <span class="wb-video-trigger">文摘面板已展开</span>
            </div>
          </div>
        </div>

        <aside class="wb-panel" data-wb-active-tab="chat" aria-label="BiliScript 文摘面板交互预览">
          <div class="wb-panel-head">
            <span class="wb-panel-author" id="wb-panel-author">UP主：复旦赵斌</span>
            <div class="wb-panel-head-actions">
              <button type="button" class="wb-mini-icon-btn" data-lightbox-src="${escapeAttr(img("demo-generative-ui.png"))}" data-lightbox-alt="BiliScript AI 对话交互图解真机截图" data-lightbox-caption="对话内直接渲染交互式图解并联动原片时间戳" aria-label="查看真机大图" title="查看真机大图">
                ${ICONS.popout}
              </button>
              <button type="button" class="wb-mini-icon-btn" data-theme-toggle aria-label="切换明暗模式" title="切换明暗模式">
                ${ICONS.sun}${ICONS.moon}
              </button>
              <button type="button" class="wb-mini-icon-btn" data-palette-toggle aria-label="切换蓝雾与刊物色板" title="切换蓝雾 / 刊物色板">
                ${ICONS.settings}
              </button>
            </div>
          </div>

          <div class="wb-tabs-row">
            <div class="wb-tabs" role="tablist" aria-label="文摘面板视图" data-seg-group="wb-tabs">
              <button type="button" id="wb-tab-subtitle" class="wb-tab" role="tab" aria-selected="false" tabindex="-1" data-wb-tab="subtitle">字幕</button>
              <button type="button" id="wb-tab-overview" class="wb-tab" role="tab" aria-selected="false" tabindex="-1" data-wb-tab="overview">概览</button>
              <button type="button" id="wb-tab-chat" class="wb-tab" role="tab" aria-selected="true" tabindex="0" data-wb-tab="chat">AI 对话</button>
            </div>
            <div class="wb-tabs-tools">
              <button type="button" class="wb-mini-icon-btn wb-tab-tool wb-tab-tool--overview" data-lightbox-src="${escapeAttr(img("demo-overview.png"))}" data-lightbox-alt="BiliScript 概览标签页真机截图" data-lightbox-caption="AI 章节分段、原话引用与时间戳跳播" aria-label="查看概览真机图" title="查看概览真机图">
                ${ICONS.fileDown}
              </button>
              <button type="button" class="wb-mini-icon-btn wb-tab-tool wb-tab-tool--chat" id="wb-chat-more-btn" data-lightbox-src="${escapeAttr(img("demo-generative-ui.png"))}" data-lightbox-alt="BiliScript AI 对话交互图解真机截图" data-lightbox-caption="对话内直接渲染交互式图解并联动原片时间戳" aria-label="查看对话真机图" title="查看对话真机图">
                ${ICONS.moreVertical}
              </button>
            </div>
          </div>

          <div class="wb-panels">
            <div id="wb-panel-subtitle" role="tabpanel" aria-labelledby="wb-tab-subtitle" data-wb-panel="subtitle" hidden="until-found">
              <div class="wb-sub-toolbar">
                <label class="wb-search-box">
                  <input type="search" id="wb-sub-search" class="wb-search-input" placeholder="搜索字幕..." aria-label="搜索演示字幕" autocomplete="off" />
                  <span class="wb-search-nav" aria-hidden="true">${ICONS.arrowUp}${ICONS.arrowDown}</span>
                </label>
                <button type="button" class="wb-lang-pill" id="wb-sub-lang-btn" aria-pressed="true">
                  <span id="wb-sub-lang-label">中英双语</span>
                  ${ICONS.chevronDown}
                </button>
                <button type="button" class="wb-mini-icon-btn" data-lightbox-src="${escapeAttr(img("demo-subtitle.png"))}" data-lightbox-alt="BiliScript 字幕标签页真机截图" data-lightbox-caption="逐句时间轴跟随、搜索过滤与多格式导出" aria-label="查看字幕真机图" title="查看字幕真机图">
                  ${ICONS.download}
                </button>
              </div>
              <div class="wb-panel-scroll wb-sub-scroll">
                <div class="wb-sub-list" id="wb-sub-list" data-bilingual="true">${subtitlesHtml}</div>
              </div>
            </div>

            <div id="wb-panel-overview" role="tabpanel" aria-labelledby="wb-tab-overview" data-wb-panel="overview" hidden="until-found">
              <div class="wb-panel-scroll wb-overview-scroll">
                <p class="wb-ov-summary">长上下文的价值不只在容量，更在于模型能否筛出关键信息。真正有效的长文本能力，需要同时提升信息压缩、结构组织与多步推理质量。</p>

                <div class="wb-group-label">章节</div>
                <div class="wb-chapter-list">${chaptersHtml}
                  <div class="wb-quote-card">
                    <p class="wb-quote-text">好的工具应当帮我们找到重点，而不是制造更多噪声。</p>
                    <div class="wb-quote-foot">
                      <button type="button" class="wb-quote-seek" data-wb-seek data-time="1:36" data-pct="22%" data-en="Good tools should surface what matters instead of adding more noise." data-zh="好的工具应当帮我们找到重点，而不是制造更多噪声。" data-chapter="好的工具应当帮我们找到重点">
                        <span class="wb-quote-play">${ICONS.play}</span>
                        <span class="wb-time-pill">1:36</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div id="wb-panel-chat" role="tabpanel" aria-labelledby="wb-tab-chat" data-wb-panel="chat">
              <div class="wb-chat-shell">
                <div class="wb-panel-scroll wb-chat-scroll">
                  <div class="wb-user-turn">
                    <div class="wb-user-msg">/generative_ui 对比长上下文与章节路由的检索精度</div>
                    <div class="wb-user-actions" aria-hidden="true">
                      <span>${ICONS.edit}</span>
                      <span>${ICONS.copy}</span>
                    </div>
                  </div>

                  <div class="wb-ai-msg">
                    <p>拖动滑块可切换上下文窗口规模，直观对比<strong>章节路由 + 区间精读</strong>与<strong>全量逐字稿塞入</strong>的检索精度差异：</p>

                    <div class="wb-gen-card" id="wb-gen-widget">
                      <div class="wb-gen-head">
                        <span class="wb-gen-title">上下文长度与有效检索精度</span>
                        <div class="wb-gen-seg" role="group" aria-label="图解显示模式">
                          <button type="button" class="wb-gen-seg-btn" data-gen-mode="both" aria-pressed="true">双曲线对比</button>
                          <button type="button" class="wb-gen-seg-btn" data-gen-mode="route" aria-pressed="false">仅章节路由</button>
                        </div>
                      </div>

                      <div class="wb-gen-slider-row">
                        <span class="wb-gen-slider-label">上下文窗口</span>
                        <input id="wb-gen-range" class="wb-gen-range" type="range" min="0" max="3" step="1" value="2" aria-label="上下文窗口规模" />
                        <span id="wb-gen-val" class="wb-gen-val">256K tokens</span>
                      </div>

                      <div class="wb-gen-kpis">
                        <div class="wb-gen-kpi">
                          <span class="wb-gen-kpi-l">章节路由召回</span>
                          <span id="wb-gen-route" class="wb-gen-kpi-v is-primary">94%</span>
                        </div>
                        <div class="wb-gen-kpi">
                          <span class="wb-gen-kpi-l">全量输入召回</span>
                          <span id="wb-gen-raw" class="wb-gen-kpi-v is-warn">61%</span>
                        </div>
                        <div class="wb-gen-kpi">
                          <span class="wb-gen-kpi-l">有效信噪比</span>
                          <span id="wb-gen-snr" class="wb-gen-kpi-v is-success">+3.4×</span>
                        </div>
                      </div>

                      <div class="wb-gen-chart">
                        <div class="wb-gen-legend">
                          <div class="wb-gen-dots">
                            <span class="wb-gen-dot"><i class="is-primary"></i>章节路由 + 精读</span>
                            <span class="wb-gen-dot"><i class="is-warn"></i>全量逐字稿塞入</span>
                          </div>
                          <span id="wb-gen-gap" class="wb-gen-gap">精度差 +33%</span>
                        </div>
                        <svg id="wb-gen-svg" class="wb-gen-svg" viewBox="0 0 360 124" width="100%" aria-label="上下文检索精度折线图"></svg>
                      </div>

                      <div class="wb-gen-seeks">
                        <button type="button" class="wb-gen-seek" data-wb-seek data-time="0:00" data-pct="6%" data-en="A longer context window expands workspace, not necessarily reasoning accuracy." data-zh="真正的进步，不只是模型记住了更多内容，更在于能否保持清晰推理。" data-chapter="长上下文：更大的空间，不等于更好的理解"><b>0:00</b> 窗口边界</button>
                        <button type="button" class="wb-gen-seek" data-wb-seek data-time="2:00" data-pct="28%" data-en="When key evidence is buried in noise, compression determines reasoning quality." data-zh="当关键线索被大量噪声淹没，压缩率与筛选策略直接决定回答上限。" data-chapter="压缩率与智能：模型为什么必须学会取舍"><b>2:00</b> 压缩取舍</button>
                        <button type="button" class="wb-gen-seek" data-wb-seek data-time="6:00" data-pct="82%" data-en="Build the chapter skeleton first, capture key notes, then ask focused follow-ups." data-zh="先通过章节建立全局骨架，再定向精读目标区间逐字稿并持续追问。" data-chapter="从阅读到追问：把被动观看变成主动探索"><b>6:00</b> 结构先行</button>
                      </div>
                    </div>

                    <ul class="wb-ai-list">
                      <li><strong>拐点观察</strong>（<button type="button" class="wb-inline-time" data-wb-seek data-time="2:00" data-pct="28%" data-en="When key evidence is buried in noise, compression determines reasoning quality." data-zh="当关键线索被大量噪声淹没，压缩率与筛选策略直接决定回答上限。" data-chapter="压缩率与智能：模型为什么必须学会取舍">2:00</button>）：超过 64K 后全量输入的有效线索迅速被次要内容稀释，精度明显下滑。</li>
                      <li><strong>实践路径</strong>（<button type="button" class="wb-inline-time" data-wb-seek data-time="6:00" data-pct="82%" data-en="Build the chapter skeleton first, capture key notes, then ask focused follow-ups." data-zh="先通过章节建立全局骨架，再定向精读目标区间逐字稿并持续追问。" data-chapter="从阅读到追问：把被动观看变成主动探索">6:00</button>）：先通过章节建立全局骨架，再定向精读目标区间逐字稿，在 256K–1M 窗口下仍能保持高位召回。</li>
                    </ul>

                    <div class="wb-ai-actions" aria-hidden="true">
                      <span>${ICONS.copy}</span>
                      <span>${ICONS.notePen}</span>
                      <span>${ICONS.fileDown}</span>
                      <span>${ICONS.volume}</span>
                      <span>${ICONS.refresh}</span>
                    </div>
                  </div>
                </div>

                <div class="wb-composer-wrap">
                  <div class="wb-model-popover" id="wb-model-popover" hidden>
                    <div class="wb-model-group-label">ModelScope</div>
                    <button type="button" class="wb-model-option" data-wb-model="ModelScope/DeepSeek-V4.1-Flash-1017" data-wb-logo="modelscope" aria-selected="true">
                      <span>DeepSeek-V4.1-Flash-1017</span>
                      ${ICONS.check}
                    </button>
                    <div class="wb-model-group-label">Gemini</div>
                    <button type="button" class="wb-model-option" data-wb-model="Gemini/gemini-4-neon" data-wb-logo="gemini" aria-selected="false">
                      <span>gemini-4-neon</span>
                      ${ICONS.check}
                    </button>
                    <div class="wb-model-group-label">DeepSeek</div>
                    <button type="button" class="wb-model-option" data-wb-model="DeepSeek/deepseek-flash" data-wb-logo="deepseek" aria-selected="false">
                      <span>deepseek-flash</span>
                      ${ICONS.check}
                    </button>
                    <div class="wb-thinking-box">
                      <div class="wb-thinking-head">
                        <span>思考强度</span>
                        <span id="wb-thinking-val" class="wb-thinking-val">Max</span>
                      </div>
                      <div class="wb-thinking-track is-max is-sparkle" id="wb-thinking-track">
                        <div class="wb-thinking-rail"></div>
                        <div class="wb-thinking-fill" id="wb-thinking-fill" style="width: 100%">
                          <span class="wb-thinking-ultra-gradient"></span>
                          <span class="wb-thinking-energy"></span>
                        </div>
                        <input id="wb-thinking-input" class="wb-thinking-input" type="range" min="0" max="4" step="1" value="4" aria-label="调节思考强度" />
                      </div>
                    </div>
                  </div>

                  <div class="wb-composer">
                    <span class="wb-composer-placeholder">聊聊这个视频，@ 引用，/ 调用技能</span>
                    <div class="wb-composer-bar">
                      <span class="wb-plus-dot" aria-hidden="true">${ICONS.plus}</span>
                      <button type="button" class="wb-model-chip" id="wb-model-trigger" aria-expanded="false" aria-controls="wb-model-popover">
                        <span class="wb-model-chip-logo" id="wb-model-logo" aria-hidden="true">
                          <span data-wb-logo="modelscope">${MODEL_LOGOS.modelscope}</span>
                          <span data-wb-logo="gemini" hidden>${MODEL_LOGOS.gemini}</span>
                          <span data-wb-logo="deepseek" hidden>${MODEL_LOGOS.deepseek}</span>
                        </span>
                        <span class="wb-model-chip-model" id="wb-model-label">DeepSeek-V4.1-Flash-1017</span>
                        <span class="wb-model-chip-level" id="wb-model-level">Max</span>
                        ${ICONS.chevronDown}
                      </button>
                      <span class="wb-send-dot" aria-hidden="true">${ICONS.send}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>

    <div class="stage-bar">
      <span class="stage-bar-label">点击或拖拽上方液态玻璃标签、滑块与时间戳可实时联动，也可查看真机截图：</span>
      <div class="stage-shot-list">${shotLinksHtml}</div>
    </div>
  </div>`;
}

export function renderLandingBody({ siteUrl, basePath, androidRelease, iosRelease = null }) {
  const img = (name) => `${basePath}assets/${name}`;
  const unixCmd = "curl -fsSL https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.sh | sh";
  const winCmd = "irm https://raw.githubusercontent.com/Edmund724/BiliScript/main/scripts/install-agent.ps1 | iex";
  const dshSource = "github:Edmund724/BiliScript#path:/packages/dsh-plugin";
  const agentPrompt = "请把这个项目下载或克隆到我选择的长期保留文件夹，告诉我准确的完整路径，并指导我在浏览器加载扩展：Chrome / Edge 在扩展管理页开启开发者模式后「加载已解压的扩展程序」选择该文件夹；桌面端 Firefox 在 about:debugging#/runtime/this-firefox 点击「临时载入附加组件」选择该文件夹中的 manifest.json。如果我在第一次安装时需要位置建议，可以推荐 macOS 或 Linux 上的 ~/Documents/biliscript，或 Windows 上的 %USERPROFILE%\\Documents\\biliscript，但不要假设我一定使用这些路径。请用简单易懂的语言一步一步指导我完成安装和配置。https://github.com/Edmund724/BiliScript";

  return `<main id="main-content" class="landing-main">
    <section class="hero" aria-labelledby="hero-title">
      <div class="hero-intro">
        <h1 id="hero-title" class="hero-title">把长视频读成<span>可追问的知识手稿</span></h1>
        <p class="hero-copy">在电脑上，边看 B 站或 YouTube 边读双语字幕、看章节概览。在安卓上，把 B 站字幕发给常用 AI，或在应用内看总结、继续追问。</p>
        <div class="hero-cta-area">
          <div class="hero-install">
            <a
              id="hero-install-cta"
              class="btn-primary"
              href="#quickstart"
              data-chrome-url="${escapeAttr(CHROME_STORE_URL)}"
              data-edge-url="${escapeAttr(EDGE_STORE_URL)}"
              data-firefox-url="${escapeAttr(FIREFOX_AMO_URL)}"
            >桌面扩展安装指南</a>
            ${renderAndroidHeroLinks(androidRelease)}
          </div>
          <p class="hero-channels">
            <span class="hero-stores">
              <a href="${escapeAttr(CHROME_STORE_URL)}" target="_blank" rel="noopener noreferrer">Chrome</a>
              <a href="${escapeAttr(EDGE_STORE_URL)}" target="_blank" rel="noopener noreferrer">Edge</a>
              <a href="${escapeAttr(FIREFOX_AMO_URL)}" target="_blank" rel="noopener noreferrer">Firefox 桌面端</a>
            </span>
            <a href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">全部版本<span>与离线包</span></a>
            <a href="#ios">iOS 实验版</a>
            <a href="${escapeAttr(DEMO_VIDEO_URL)}" target="_blank" rel="noopener noreferrer">观看演示视频</a>
          </p>
        </div>
      </div>

      ${renderInteractiveWorkbench(img)}
    </section>

    <section id="android" class="workflow-row" aria-labelledby="android-heading">
      <div class="workflow-copy">
        <h2 id="android-heading" class="section-title">在安卓上，把 B 站字幕发给常用 AI</h2>
        <p class="workflow-text">从 B 站分享视频到 BiliScript，选择 AI 应用，就能转发带时间戳的字幕和摘要提示词。复制或转发都无需配置 API Key，回答留在接收应用里。</p>
        <p class="workflow-text">在 BiliScript 里可以按时间戳对照原文。配置 AI 平台后，还能生成视频总结，接着问感兴趣的细节。</p>
        ${renderAndroidDownloadBlock(androidRelease)}
        <a class="text-link" href="${escapeAttr(siteUrl("docs/android.html"))}">查看安卓端上手指南与截图 ${ICONS.arrowRight}</a>
      </div>
      <div class="workflow-media">
        <button type="button" class="shot-figure shot-figure--android" data-lightbox-src="${escapeAttr(img("android/summary.png"))}" data-lightbox-alt="安卓端的视频总结示例" data-lightbox-caption="安卓端 · 视频总结示例" aria-label="放大安卓端视频总结截图">
          <img src="${escapeAttr(img("android/summary.png"))}" width="1080" height="2400" alt="安卓端的视频总结示例" loading="lazy" />
        </button>
      </div>
    </section>

    <section id="ios" class="workflow-section" aria-labelledby="ios-heading">
      <div class="section-header">
        <h2 id="ios-heading" class="section-title">iOS 实验版（未签名 IPA）</h2>
        <p class="section-desc">iPhone / iPad（iOS 18.5+）使用与安卓同源的阅读和对话内核，支持系统分享扩展、离线公式与图表渲染。暂不上架 App Store、不提供官方签名或 TestFlight，下载未签名包后需用 AltStore / SideStore / Sideloadly 等工具自签安装（或用 Xcode 从源码编译），步骤与分享扩展限制见下方说明。</p>
        ${renderIosDownloadBlock(iosRelease)}
        <a class="text-link" href="${escapeAttr(`${REPO_BLOB_BASE}apps/ios/README.md`)}" target="_blank" rel="noopener noreferrer">查看自签安装、限制与源码编译说明 ${ICONS.arrowRight}</a>
      </div>
    </section>

    <section class="workflow-section" aria-labelledby="features-heading">
      <div class="section-header">
        <h2 id="features-heading" class="section-title">浏览器扩展</h2>
        <p class="section-desc">从字幕采集、结构化精读、交互式图解到多模态问答和本地编码 Agent 联动，原生融入 B 站与 YouTube 播放页，支持浏览器原生侧边栏、置顶画中画与蓝雾 / 刊物双主题切换。</p>
      </div>

      <div class="workflow-list">
        <article class="workflow-row">
          <div class="workflow-copy">
            <h3 class="workflow-title">字幕精读、免 Key 双语翻译与无字幕语音转写</h3>
            <p class="workflow-text">逐句时间轴跳播、划词朗读、当前句复读、关键词检索与多格式导出（Markdown / SRT / WebVTT / TXT）。内置免 Key <code>Index-Translate</code> 与 Chrome 本地翻译，支持播放器双语叠层及画中画同步跟随；遇到无字幕视频，支持浏览器内置离线 SenseVoice（免 Key）、阿里云百炼、Groq（需国外网络）、腾讯云 ASR 或本地 Whisper 边转边看。</p>
            <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}#语音识别无字幕视频转写">查看翻译与 ASR 配置 ${ICONS.arrowRight}</a>
          </div>
          <div class="workflow-media">
            <button type="button" class="shot-figure" data-lightbox-src="${escapeAttr(img("demo-subtitle.png"))}" data-lightbox-alt="BiliScript 字幕精读与检索" data-lightbox-caption="逐句时间轴、关键词检索与多格式导出" aria-label="查看大图：字幕精读与检索">
              <img src="${escapeAttr(img("demo-subtitle.png"))}" alt="BiliScript 字幕标签页" width="538" height="1098" loading="lazy" />
            </button>
          </div>
        </article>

        <article class="workflow-row workflow-row--reverse">
          <div class="workflow-copy">
            <h3 class="workflow-title">章节概览、原话引用与时间戳视频笔记</h3>
            <p class="workflow-text">优先读取简介时间轴零 Token 构建骨架，按需或自动生成 AI 章节摘要，并在章节正文中保留可跳转的原话引用，可选纳入评论区与 B 站弹幕；YouTube 公开视频接入 Gemini 官方接口可直接原生看片。内置全标签页常驻的笔记草稿抽屉，一键导出内嵌关键帧的 Markdown 笔记。</p>
            <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}#ai-模型平台总结对话与可选翻译">了解模型平台选择 ${ICONS.arrowRight}</a>
          </div>
          <div class="workflow-media">
            <button type="button" class="shot-figure" data-lightbox-src="${escapeAttr(img("demo-overview.png"))}" data-lightbox-alt="BiliScript 章节概览与原话引用" data-lightbox-caption="AI 章节分段、原话引用与时间戳跳播" aria-label="查看大图：章节概览">
              <img src="${escapeAttr(img("demo-overview.png"))}" alt="BiliScript 概览标签页" width="538" height="1098" loading="lazy" />
            </button>
          </div>
        </article>

        <article class="workflow-row">
          <div class="workflow-copy">
            <h3 class="workflow-title">对话内交互图解与视频原生微件</h3>
            <p class="workflow-text">输入 <code>/generative_ui</code> 即可在沙盒对话流中直接渲染可交互图表、滑块模拟与对比视图，内置主题令牌无缝跟随蓝雾与刊物四象限，点击图解中的时间戳胶囊直接跳回原片时刻；同时支持静态 SVG 与看点连播单、时间戳自测卡、Anki 抽认卡三类视频原生微件。</p>
            <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}#ai-模型平台总结对话与可选翻译">了解对话技能与模型支持 ${ICONS.arrowRight}</a>
          </div>
          <div class="workflow-media">
            <button type="button" class="shot-figure shot-figure--generative" data-lightbox-src="${escapeAttr(img("demo-generative-ui.png"))}" data-lightbox-alt="BiliScript AI 对话交互图解" data-lightbox-caption="对话内直接渲染交互式图解并联动原片时间戳" aria-label="查看大图：AI 对话交互图解">
              <img src="${escapeAttr(img("demo-generative-ui.png"))}" alt="BiliScript AI 对话交互图解" width="538" height="1098" loading="lazy" />
            </button>
          </div>
        </article>

        <article class="workflow-row workflow-row--reverse">
          <div class="workflow-copy">
            <h3 class="workflow-title">长视频多模态追问、模型与思考强度调节</h3>
            <p class="workflow-text">长视频走章节路由 + BM25 混合召回与区间逐字稿精读，支持批量总结、<code>@</code> 跨视频引用、<code>/</code> 技能指令、划词解释与引用追问、截图提问标注、粘贴图片与多时间点截帧。内置多厂商模型切换、无级思考强度调节与免 Key 联网搜索，所有回答附带可点击溯源时间戳。</p>
            <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}#联网搜索免-key-开箱即用">了解联网搜索与模型能力 ${ICONS.arrowRight}</a>
          </div>
          <div class="workflow-media workflow-media--pair">
            <button type="button" class="shot-figure" data-lightbox-src="${escapeAttr(img("demo-ai-chat.png"))}" data-lightbox-alt="BiliScript 多轮 AI 对话" data-lightbox-caption="围绕视频内容的连续追问与证据溯源" aria-label="查看大图：多轮 AI 对话">
              <img src="${escapeAttr(img("demo-ai-chat.png"))}" alt="BiliScript AI 对话标签页" width="538" height="1098" loading="lazy" />
            </button>
            <button type="button" class="shot-figure shot-figure--bottom" data-lightbox-src="${escapeAttr(img("demo-model-thinking.png"))}" data-lightbox-alt="BiliScript 模型与思考强度选择弹层" data-lightbox-caption="随时切换模型并调节思考深度" aria-label="查看大图：模型与思考强度调节">
              <img src="${escapeAttr(img("demo-model-thinking.png"))}" alt="BiliScript 模型与思考强度选择弹层" width="538" height="1098" loading="lazy" />
            </button>
          </div>
        </article>
      </div>

      <div class="capabilities-band">
        <div class="capability-col">
          <h3 class="workflow-title">实时音画伴看</h3>
          <p class="workflow-text">Chrome 与 Edge 端支持接入 MOSS Live 和 Gemini Live，边看视频或直播边语音交流，可直接语音控播倍速、进度与音量，也支持视频原声压低与文字插话。</p>
          <a class="text-link" href="${escapeAttr(siteUrl("docs/guide.html"))}">查看伴看配置说明 ${ICONS.arrowRight}</a>
        </div>
        <div class="capability-col">
          <h3 class="workflow-title">Agent 接入</h3>
          <p class="workflow-text">只安装 biliscript Skill，能直接请求 B 站接口的 Agent 就能免登录读取公开字幕。通过 DSH 原生插件、Skill + CLI 或 MCP 连接扩展后，还能读取 B 站和 YouTube 的热评与关键帧。</p>
          <a class="text-link" href="${escapeAttr(siteUrl("docs/agent-bridge.html"))}">查看 Agent 接入指南 ${ICONS.arrowRight}</a>
        </div>
      </div>
    </section>

    <section class="quickstart-section" id="quickstart" aria-labelledby="quickstart-heading">
      <div class="section-header">
        <h2 id="quickstart-heading" class="section-title">浏览器扩展三步上手</h2>
        <p class="section-desc">所有请求由浏览器直连目标服务商，无后端中转；详细排障与模型对比见 <a href="${escapeAttr(siteUrl("docs/guide.html"))}">配置与排障指南</a>。</p>
      </div>

      <ol class="steps-list">
        <li class="step-item">
          <span class="step-index" aria-hidden="true">1</span>
          <h3 class="step-title">从应用商店安装或加载离线包</h3>
          <p class="step-body">推荐直接从 <a href="${escapeAttr(CHROME_STORE_URL)}" target="_blank" rel="noopener noreferrer">Chrome 应用商店</a>、<a href="${escapeAttr(EDGE_STORE_URL)}" target="_blank" rel="noopener noreferrer">Edge 加载项商店</a> 或 <a href="${escapeAttr(FIREFOX_AMO_URL)}" target="_blank" rel="noopener noreferrer">Firefox 附加组件</a> 安装并自动更新；也可在 <a href="${escapeAttr(RELEASES_URL)}" target="_blank" rel="noopener noreferrer">Releases</a> 下载 <code>Chromium.zip</code> 或 <code>Firefox.zip</code> 离线加载。</p>
          <details class="agent-prompt-details">
            <summary>让编程 Agent 一步步引导安装</summary>
            <p id="agent-install-prompt">${escapeHtml(agentPrompt)}</p>
            <div class="prompt-copy-row">
              ${renderCopyControl("agent-install-prompt", "复制引导提示词")}
              <span class="prompt-copy-note">请勿把 API Key 发给 Agent</span>
            </div>
          </details>
        </li>

        <li class="step-item">
          <span class="step-index" aria-hidden="true">2</span>
          <h3 class="step-title">开箱即用，按需填入免费 Key</h3>
          <p class="step-body">内置 <code>Index-Translate</code> 双语字幕翻译与联网搜索无需任何配置。如需 AI 章节总结、多轮问答或无字幕转写，可在首次安装引导页或面板设置中选用 <a href="https://modelscope.cn/" target="_blank" rel="noopener noreferrer">ModelScope</a>、商汤、AMD，或浏览器内置离线 SenseVoice（免 Key）、阿里云百炼、Groq（需国外网络）、腾讯云 ASR 等免费方案，亦支持任意 OpenAI / Anthropic / Gemini 接口。</p>
        </li>

        <li class="step-item">
          <span class="step-index" aria-hidden="true">3</span>
          <h3 class="step-title">按需接入本地 Agent（可选）</h3>
          <div class="cmd-switcher">
            <div class="cmd-tabs" role="tablist" aria-label="选择接入方式或操作系统" data-seg-group="cmd">
              <button type="button" id="cmd-tab-dsh" class="cmd-tab" role="tab" aria-selected="true" tabindex="0" data-cmd-tab="dsh">DSH 插件</button>
              <button type="button" id="cmd-tab-unix" class="cmd-tab" role="tab" aria-selected="false" tabindex="-1" data-cmd-tab="unix">macOS / Linux</button>
              <button type="button" id="cmd-tab-win" class="cmd-tab" role="tab" aria-selected="false" tabindex="-1" data-cmd-tab="win">Windows</button>
            </div>
            <div class="cmd-panels">
              <div role="tabpanel" aria-labelledby="cmd-tab-dsh" data-cmd-panel="dsh">
                <div class="code-block" data-lang="text">
                  <pre tabindex="0"><code id="install-cmd-dsh">${escapeHtml(dshSource)}</code></pre>
                  ${renderCopyControl("install-cmd-dsh", "复制 DSH 插件地址")}
                </div>
              </div>
              <div role="tabpanel" aria-labelledby="cmd-tab-unix" data-cmd-panel="unix" hidden="until-found">
                <div class="code-block" data-lang="text">
                  <pre tabindex="0"><code id="install-cmd-unix">${escapeHtml(unixCmd)}</code></pre>
                  ${renderCopyControl("install-cmd-unix", "复制 macOS / Linux 安装命令")}
                </div>
              </div>
              <div role="tabpanel" aria-labelledby="cmd-tab-win" data-cmd-panel="win" hidden="until-found">
                <div class="code-block" data-lang="text">
                  <pre tabindex="0"><code id="install-cmd-win">${escapeHtml(winCmd)}</code></pre>
                  ${renderCopyControl("install-cmd-win", "复制 Windows 安装命令")}
                </div>
              </div>
            </div>
          </div>
          <p class="step-body">仅读取 B 站公开字幕时，可跳过桥接，按 <a href="${escapeAttr(siteUrl("docs/agent-bridge.html"))}">Agent 接入指南</a> 只安装 Skill。连接扩展时，DSH 在「插件 → 添加插件」填入上方地址即可，Skill + CLI 或 MCP 需要 Node.js 22.20+。</p>
        </li>
      </ol>
    </section>

    <section class="privacy-band" aria-label="隐私与运行架构声明">
      <p class="privacy-statement">无后端服务器，不售卖或中转 API Key；所有密钥、缓存与对话记录均仅保存在本机浏览器，请求直连你选定的服务商。</p>
      <div class="privacy-links">
        <a class="text-link" href="${escapeAttr(siteUrl("privacy.html"))}">查看权限与隐私说明 ${ICONS.arrowRight}</a>
      </div>
    </section>

    <dialog id="shot-lightbox" class="lightbox-dialog" closedby="any" aria-label="截图预览">
      <div class="lightbox-head">
        <span id="lightbox-caption" class="lightbox-caption"></span>
        <button type="button" id="lightbox-close" class="icon-btn" aria-label="关闭预览" autofocus>${ICONS.close}</button>
      </div>
      <img id="lightbox-img" class="lightbox-img" src="" alt="" />
    </dialog>
  </main>`;
}

function renderToc(headings) {
  if (!headings || headings.length === 0) return "";
  const items = headings
    .map(
      (h) =>
        `<li class="toc-level-${h.level}"><a href="#${escapeAttr(h.id)}">${escapeHtml(h.text)}</a></li>`
    )
    .join("\n");
  return `<aside class="toc-rail" aria-label="本页目录">
    <div class="toc-title">本页目录</div>
    <nav class="toc-nav">
      <ul>${items}</ul>
    </nav>
  </aside>`;
}

function renderPager(pages, currentPage, siteUrl) {
  if (currentPage.inNav === false) {
    const parent = currentPage.parentOut
      ? pages.find((p) => p.out === currentPage.parentOut)
      : null;
    if (!parent) return "";
    return `<nav class="doc-pager" aria-label="返回上级文档"><a href="${escapeAttr(siteUrl(parent.out))}">← 返回：${escapeHtml(parent.navTitle)}</a><span></span></nav>`;
  }
  const navPages = pages.filter((p) => p.inNav !== false);
  const currentIndex = navPages.findIndex((p) => p.out === currentPage.out);
  const prev = currentIndex > 0 ? navPages[currentIndex - 1] : null;
  const next = currentIndex >= 0 && currentIndex < navPages.length - 1 ? navPages[currentIndex + 1] : null;
  if (!prev && !next) return "";
  const prevHtml = prev
    ? `<a href="${escapeAttr(siteUrl(prev.out))}">← 上一篇：${escapeHtml(prev.navTitle)}</a>`
    : `<span></span>`;
  const nextHtml = next
    ? `<a href="${escapeAttr(siteUrl(next.out))}">下一篇：${escapeHtml(next.navTitle)} →</a>`
    : `<span></span>`;
  return `<nav class="doc-pager" aria-label="上下篇导航">${prevHtml}${nextHtml}</nav>`;
}

export function renderPageHtml({
  pages,
  page,
  version,
  title,
  bodyHtml,
  headings,
  androidRelease,
  iosRelease = null,
  siteUrl,
  basePath
}) {
  const isHome = page.out === "index.html";
  const activeNavOut = page.parentOut || page.out;
  const fullTitle = isHome ? "BiliScript · B 站与 YouTube 视频文摘" : `${title} · BiliScript 文档`;
  const logoUrl = `${basePath}assets/biliscript-logo.svg`;
  const cssUrl = `${basePath}assets/docs.css`;
  const jsUrl = `${basePath}assets/docs.js`;

  const mainHtml = isHome
    ? renderLandingBody({ siteUrl, basePath, androidRelease, iosRelease })
    : `<div class="doc-shell${headings.length === 0 ? " no-toc" : ""}">
        <main id="main-content" class="doc-main">
          <article class="markdown-body">${bodyHtml}</article>
          ${renderPager(pages, page, siteUrl)}
        </main>
        ${renderToc(headings)}
      </div>`;

  return `<!doctype html>
<html lang="zh-CN" data-palette="flyme" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <script>
    try {
      var savedTheme = localStorage.getItem("biliscript-docs-theme");
      var sysDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      var effectiveTheme = savedTheme === "light" || savedTheme === "dark" ? savedTheme : (sysDark ? "dark" : "light");
      document.documentElement.setAttribute("data-theme", effectiveTheme);
      if (savedTheme === "light" || savedTheme === "dark") {
        document.querySelector('meta[name="color-scheme"]').setAttribute("content", savedTheme);
      }
      var savedPalette = localStorage.getItem("biliscript-docs-palette");
      if (savedPalette === "flyme" || savedPalette === "editorial") {
        document.documentElement.setAttribute("data-palette", savedPalette);
      }
    } catch (_) {}
  </script>
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeAttr(page.description)}" />
  <link rel="icon" type="image/svg+xml" href="${escapeAttr(logoUrl)}" />
  <link rel="stylesheet" href="${escapeAttr(cssUrl)}" />
</head>
<body class="${isHome ? "page-home" : "page-doc"}">
  <div class="site-backdrop" aria-hidden="true"></div>
  <a class="skip-link" href="#main-content">跳至正文</a>

  ${renderTopHeader({ pages, activeNavOut, siteUrl, basePath })}
  ${renderMobileDrawer({ pages, activeNavOut, siteUrl })}

  ${mainHtml}

  ${renderFooter({ page, version, siteUrl })}

  <script src="${escapeAttr(jsUrl)}" defer></script>
</body>
</html>
`;
}
