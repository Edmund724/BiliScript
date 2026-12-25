import { attachSegmentedControl } from "@biliscript/reader/ui/segmented-control";

(() => {
  const THEME_KEY = "biliscript-docs-theme";
  const PALETTE_KEY = "biliscript-docs-palette";
  const colorMeta = document.querySelector('meta[name="color-scheme"]');
  const root = document.documentElement;
  const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");

  function getEffectiveScheme() {
    const content = colorMeta?.getAttribute("content") || "light dark";
    if (content === "light" || content === "dark") return content;
    return darkMedia.matches ? "dark" : "light";
  }

  const allSegHandles = [];

  function runWithoutTransitions(fn) {
    root.setAttribute("data-theme-switching", "1");
    void root.offsetHeight;
    fn();
    void root.offsetHeight;
    requestAnimationFrame(() => {
      root.removeAttribute("data-theme-switching");
    });
  }

  function syncThemeAttr() {
    runWithoutTransitions(() => {
      root.setAttribute("data-theme", getEffectiveScheme());
    });
    allSegHandles.forEach((handle) => handle.sync({ animate: false }));
  }

  function applyScheme(value) {
    runWithoutTransitions(() => {
      if (colorMeta) {
        colorMeta.setAttribute("content", value);
      }
      root.setAttribute("data-theme", getEffectiveScheme());
    });
    allSegHandles.forEach((handle) => handle.sync({ animate: false }));
  }

  root.setAttribute("data-theme", getEffectiveScheme());
  darkMedia.addEventListener("change", syncThemeAttr);

  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const current = getEffectiveScheme();
      const target = current === "dark" ? "light" : "dark";
      const system = darkMedia.matches ? "dark" : "light";
      try {
        if (target === system) {
          localStorage.removeItem(THEME_KEY);
          applyScheme("light dark");
        } else {
          localStorage.setItem(THEME_KEY, target);
          applyScheme(target);
        }
      } catch (_) {
        applyScheme(target);
      }
    });
  });

  const paletteHandles = [];

  function applyPalette(palette, animate = true) {
    const next = palette === "editorial" ? "editorial" : "flyme";
    runWithoutTransitions(() => {
      root.setAttribute("data-palette", next);
      document.querySelectorAll("[data-palette-option]").forEach((btn) => {
        const active = btn.getAttribute("data-palette-option") === next;
        btn.setAttribute("aria-selected", String(active));
        btn.tabIndex = active ? 0 : -1;
      });
    });
    paletteHandles.forEach((handle) => handle.sync({ animate }));
  }

  document.querySelectorAll('.palette-switch[data-seg-group="palette"]').forEach((tablist) => {
    if (!(tablist instanceof HTMLElement)) return;
    const tabs = () => Array.from(tablist.querySelectorAll("button[data-palette-option]"));
    const selectPaletteBtn = (btn, moveFocus) => {
      const target = btn.getAttribute("data-palette-option") || "flyme";
      applyPalette(target, true);
      try {
        localStorage.setItem(PALETTE_KEY, target);
      } catch (_) {}
      if (moveFocus) btn.focus();
    };
    const handle = attachSegmentedControl({
      tablist,
      getTabs: tabs,
      getActiveIndex: () => {
        const list = tabs();
        const idx = list.findIndex((b) => b.getAttribute("aria-selected") === "true");
        return idx >= 0 ? idx : 0;
      },
      onSelect: (index, event) => {
        const btn = tabs()[index];
        if (!btn) return;
        selectPaletteBtn(btn, event.moveFocus);
      }
    });
    tabs().forEach((btn) => {
      btn.addEventListener("click", () => selectPaletteBtn(btn, false));
    });
    paletteHandles.push(handle);
    allSegHandles.push(handle);
  });

  document.querySelectorAll("[data-palette-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const current = root.getAttribute("data-palette") === "editorial" ? "editorial" : "flyme";
      const target = current === "flyme" ? "editorial" : "flyme";
      applyPalette(target, true);
      try {
        localStorage.setItem(PALETTE_KEY, target);
      } catch (_) {}
    });
  });

  applyPalette(root.getAttribute("data-palette") || "flyme", false);

  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY) {
      applyScheme(event.newValue === "light" || event.newValue === "dark" ? event.newValue : "light dark");
    } else if (event.key === PALETTE_KEY) {
      applyPalette(event.newValue || "flyme", true);
    }
  });

  const stickyHeader = document.querySelector(".site-header");
  if (stickyHeader && !CSS.supports("container-type", "scroll-state")) {
    const sentinel = document.createElement("div");
    sentinel.setAttribute("aria-hidden", "true");
    sentinel.style.cssText = "position:absolute;top:0;left:0;width:1px;height:1px;pointer-events:none;";
    stickyHeader.before(sentinel);
    const observer = new IntersectionObserver(
      ([entry]) => {
        stickyHeader.classList.toggle("is-stuck", !entry.isIntersecting);
      },
      { threshold: 0 }
    );
    observer.observe(sentinel);
  }

  const installCta = document.getElementById("hero-install-cta");
  if (installCta instanceof HTMLAnchorElement) {
    const ua = navigator.userAgent || "";
    if (/\bAndroid\b/i.test(ua) || navigator.userAgentData?.platform === "Android") {
      const androidSection = document.getElementById("android");
      const download = androidSection?.querySelector(".android-download");
      const channels = document.querySelector(".hero-channels");
      if (download && channels) {
        installCta.classList.remove("btn-primary");
        channels.prepend(installCta);
        document.querySelector(".hero-install").replaceWith(download);
        document.querySelector(".workbench-wrap").before(androidSection);
      }
    } else {
      const store = [
        [/\bEdg\//, "Edge", installCta.dataset.edgeUrl],
        [/\bFirefox\//, "Firefox", installCta.dataset.firefoxUrl],
        [/\bChrome\//, "Chrome", installCta.dataset.chromeUrl]
      ].find(([pattern]) => pattern.test(ua));
      if (store) {
        const [, browser, url] = store;
        installCta.href = url;
        installCta.target = "_blank";
        installCta.rel = "noopener noreferrer";
        installCta.textContent = `安装 ${browser} 扩展`;
      }
    }
  }

  let supportsDisplayTransition;
  function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
      return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
  }

  function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
  }

  async function closeTopLayerDialog(dialog) {
    if (!dialog.open) return;
    if (!supportsTopLayerExit()) {
      dialog.setAttribute("data-closing", "");
      const animations = dialog.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 600))
        ]);
      }
      if (!dialog.hasAttribute("data-closing")) return;
      dialog.removeAttribute("data-closing");
    }
    dialog.close();
  }

  function enhanceModalDialog(dialog, closeBtn, onClose) {
    if (!(dialog instanceof HTMLDialogElement)) return;
    closeBtn?.addEventListener("click", () => closeTopLayerDialog(dialog));

    dialog.addEventListener("cancel", (event) => {
      if (!supportsTopLayerExit()) {
        event.preventDefault();
        closeTopLayerDialog(dialog);
      }
    });

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) closeTopLayerDialog(dialog);
      });
    }

    if (onClose) {
      dialog.addEventListener("close", onClose);
    }
  }

  const drawer = document.getElementById("mobile-drawer");
  const drawerOpenBtn = document.querySelector("[data-drawer-open]");
  const drawerCloseBtn = document.querySelector("[data-drawer-close]");

  if (drawer instanceof HTMLDialogElement && drawerOpenBtn) {
    drawerOpenBtn.addEventListener("click", () => {
      if (!drawer.open) {
        drawer.showModal();
        drawerOpenBtn.setAttribute("aria-expanded", "true");
        paletteHandles.forEach((h) => h.sync({ animate: false }));
      }
    });
    enhanceModalDialog(drawer, drawerCloseBtn, () => {
      drawerOpenBtn.setAttribute("aria-expanded", "false");
    });
  }

  for (const image of document.querySelectorAll(".markdown-body p > img:only-child")) {
    const link = document.createElement("a");
    link.href = image.src;
    image.replaceWith(link);
    link.append(image);
  }

  const lightbox = document.getElementById("shot-lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxCaption = document.getElementById("lightbox-caption");
  const lightboxClose = document.getElementById("lightbox-close");

  if (lightbox instanceof HTMLDialogElement && lightboxImg) {
    document.querySelectorAll("[data-lightbox-src]").forEach((trigger) => {
      trigger.addEventListener("click", () => {
        const src = trigger.getAttribute("data-lightbox-src");
        const alt = trigger.getAttribute("data-lightbox-alt") || "";
        const caption = trigger.getAttribute("data-lightbox-caption") || "";
        if (!src) return;
        lightboxImg.setAttribute("src", src);
        lightboxImg.setAttribute("alt", alt);
        if (lightboxCaption) lightboxCaption.textContent = caption;
        lightbox.showModal();
        lightbox.scrollTop = 0;
      });
    });
    enhanceModalDialog(lightbox, lightboxClose);
  }

  function bindSegmentedTabGroup({ tablistSelector, tabSelector, panelSelector, keyAttr, panelAttr, onChange }) {
    const tablist = document.querySelector(tablistSelector);
    const tabs = Array.from(document.querySelectorAll(tabSelector));
    const panels = Array.from(document.querySelectorAll(panelSelector));
    if (!(tablist instanceof HTMLElement) || tabs.length === 0 || panels.length === 0) return null;

    function selectByIndex(index, moveFocus, animate = true) {
      const nextTab = tabs[index];
      if (!nextTab) return;
      const key = nextTab.getAttribute(keyAttr) || "";
      tabs.forEach((tab, idx) => {
        const active = idx === index;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
      });
      panels.forEach((panel) => {
        const active = panel.getAttribute(panelAttr) === key;
        if (active) {
          panel.removeAttribute("hidden");
        } else {
          panel.setAttribute("hidden", "until-found");
        }
      });
      onChange?.(key);
      handle.sync({ animate });
      if (moveFocus) {
        nextTab.focus();
      }
    }

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => tabs,
      getActiveIndex: () => {
        const idx = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
        return idx >= 0 ? idx : 0;
      },
      onSelect: (index, event) => {
        selectByIndex(index, event.moveFocus, true);
      }
    });

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => selectByIndex(index, false, true));
    });

    panels.forEach((panel) => {
      panel.addEventListener("beforematch", () => {
        const key = panel.getAttribute(panelAttr);
        const idx = tabs.findIndex((t) => t.getAttribute(keyAttr) === key);
        if (idx >= 0) selectByIndex(idx, false, false);
      });
    });

    allSegHandles.push(handle);
    return handle;
  }

  const wbPanel = document.querySelector(".wb-panel");
  const modelPopover = document.getElementById("wb-model-popover");
  const modelTrigger = document.getElementById("wb-model-trigger");
  const composerWrap = document.querySelector(".wb-composer-wrap");

  function setModelPopoverOpen(open) {
    if (!modelPopover || !modelTrigger) return;
    if (open) {
      modelPopover.removeAttribute("hidden");
      modelTrigger.setAttribute("aria-expanded", "true");
      composerWrap?.setAttribute("data-popover-open", "true");
    } else {
      modelPopover.setAttribute("hidden", "");
      modelTrigger.setAttribute("aria-expanded", "false");
      composerWrap?.removeAttribute("data-popover-open");
    }
  }

  bindSegmentedTabGroup({
    tablistSelector: '.wb-tabs[data-seg-group="wb-tabs"]',
    tabSelector: "[data-wb-tab]",
    panelSelector: "[data-wb-panel]",
    keyAttr: "data-wb-tab",
    panelAttr: "data-wb-panel",
    onChange: (key) => {
      wbPanel?.setAttribute("data-wb-active-tab", key);
      if (key !== "chat") {
        setModelPopoverOpen(false);
      }
    }
  });

  bindSegmentedTabGroup({
    tablistSelector: '.cmd-tabs[data-seg-group="cmd"]',
    tabSelector: "[data-cmd-tab]",
    panelSelector: "[data-cmd-panel]",
    keyAttr: "data-cmd-tab",
    panelAttr: "data-cmd-panel"
  });

  const workbench = document.querySelector(".workbench");
  if (workbench) {
    const addressText = document.getElementById("wb-address-text");
    const controlSiteLabel = document.getElementById("wb-control-site-label");
    const videoAuthor = document.getElementById("wb-video-author");
    const panelAuthor = document.getElementById("wb-panel-author");
    const playerChapter = document.getElementById("wb-player-chapter");
    const playerClock = document.getElementById("wb-player-clock");
    const progressFill = document.getElementById("wb-progress-fill");
    const captionBox = document.getElementById("wb-player-caption");
    const captionZh = document.getElementById("wb-caption-zh");
    const captionEn = document.getElementById("wb-caption-en");
    const bilingualToggle = document.getElementById("wb-bilingual-toggle");

    const siteProfiles = {
      bilibili: {
        address: "bilibili.com/video/BV1mAam6tEL8",
        controlLabel: "B 站播放器 · 双语字幕叠层",
        authorMeta: "复旦赵斌 · 42.7 万次观看",
        panelAuthor: "UP主：复旦赵斌"
      },
      youtube: {
        address: "youtube.com/watch?v=9xK2mN8pQ4E",
        controlLabel: "YouTube 播放器 · 双语字幕叠层",
        authorMeta: "Systems Roundtable · 427K views",
        panelAuthor: "频道：Systems Roundtable"
      }
    };

    const siteSwitch = document.querySelector('.wb-site-switch[data-seg-group="site"]');
    if (siteSwitch instanceof HTMLElement) {
      const siteTabs = Array.from(siteSwitch.querySelectorAll("button[data-wb-site-btn]"));
      const selectSite = (index, moveFocus) => {
        const btn = siteTabs[index];
        if (!btn) return;
        const site = btn.getAttribute("data-wb-site-btn") === "youtube" ? "youtube" : "bilibili";
        const profile = siteProfiles[site];
        workbench.setAttribute("data-wb-site", site);
        siteTabs.forEach((el, idx) => {
          const active = idx === index;
          el.setAttribute("aria-selected", String(active));
          el.tabIndex = active ? 0 : -1;
        });
        if (addressText) addressText.textContent = profile.address;
        if (controlSiteLabel) controlSiteLabel.textContent = profile.controlLabel;
        if (videoAuthor) videoAuthor.textContent = profile.authorMeta;
        if (panelAuthor) panelAuthor.textContent = profile.panelAuthor;
        siteHandle.sync({ animate: true });
        if (moveFocus) btn.focus();
      };

      const siteHandle = attachSegmentedControl({
        tablist: siteSwitch,
        getTabs: () => siteTabs,
        getActiveIndex: () => {
          const idx = siteTabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
          return idx >= 0 ? idx : 0;
        },
        onSelect: (index, event) => selectSite(index, event.moveFocus)
      });

      siteTabs.forEach((btn, index) => {
        btn.addEventListener("click", () => selectSite(index, false));
      });
      allSegHandles.push(siteHandle);
    }

    const seekTriggers = Array.from(document.querySelectorAll("[data-wb-seek]"));
    seekTriggers.forEach((trigger) => {
      trigger.addEventListener("click", () => {
        const time = trigger.getAttribute("data-time") || "0:00";
        const pct = trigger.getAttribute("data-pct") || "6%";
        const zh = trigger.getAttribute("data-zh") || "";
        const en = trigger.getAttribute("data-en") || "";
        const chapter = trigger.getAttribute("data-chapter") || "";

        if (playerClock) playerClock.textContent = `${time} / 7:41`;
        if (progressFill) progressFill.style.setProperty("--wb-progress", pct);
        if (captionZh && zh) captionZh.textContent = zh;
        if (captionEn && en) captionEn.textContent = en;
        if (playerChapter && chapter) playerChapter.textContent = chapter;

        document.querySelectorAll(".wb-chapter-item, .wb-sub-item").forEach((item) => {
          item.classList.toggle("is-active", item.getAttribute("data-time") === time);
        });
      });
    });

    bilingualToggle?.addEventListener("click", () => {
      const next = bilingualToggle.getAttribute("aria-pressed") !== "true";
      bilingualToggle.setAttribute("aria-pressed", String(next));
      bilingualToggle.textContent = next ? "双语字幕：开" : "双语字幕：仅中文";
      captionBox?.setAttribute("data-bilingual", String(next));
    });

    const subSearch = document.getElementById("wb-sub-search");
    const subList = document.getElementById("wb-sub-list");
    const subLangBtn = document.getElementById("wb-sub-lang-btn");
    const subLangLabel = document.getElementById("wb-sub-lang-label");

    if (subSearch instanceof HTMLInputElement && subList) {
      const subItems = Array.from(subList.querySelectorAll(".wb-sub-item"));
      const rawZh = new WeakMap();
      subItems.forEach((item) => {
        const zhEl = item.querySelector(".wb-sub-zh");
        if (zhEl) rawZh.set(item, zhEl.textContent || "");
      });

      subSearch.addEventListener("input", () => {
        const q = subSearch.value.trim();
        const lower = q.toLowerCase();
        subItems.forEach((item) => {
          const zhText = rawZh.get(item) || "";
          const enText = item.querySelector(".wb-sub-en")?.textContent || "";
          const matched = !lower || zhText.toLowerCase().includes(lower) || enText.toLowerCase().includes(lower);
          item.hidden = !matched;
          const zhEl = item.querySelector(".wb-sub-zh");
          if (!zhEl) return;
          if (!q || !zhText.toLowerCase().includes(lower)) {
            zhEl.textContent = zhText;
            return;
          }
          const idx = zhText.toLowerCase().indexOf(lower);
          zhEl.textContent = "";
          if (idx > 0) zhEl.append(document.createTextNode(zhText.slice(0, idx)));
          const mark = document.createElement("mark");
          mark.textContent = zhText.slice(idx, idx + q.length);
          zhEl.append(mark);
          if (idx + q.length < zhText.length) {
            zhEl.append(document.createTextNode(zhText.slice(idx + q.length)));
          }
        });
      });
    }

    if (subLangBtn && subList && subLangLabel) {
      subLangBtn.addEventListener("click", () => {
        const next = subLangBtn.getAttribute("aria-pressed") !== "true";
        subLangBtn.setAttribute("aria-pressed", String(next));
        subList.setAttribute("data-bilingual", String(next));
        subLangLabel.textContent = next ? "中英双语" : "中文";
      });
    }

    const genRange = document.getElementById("wb-gen-range");
    const genVal = document.getElementById("wb-gen-val");
    const genRoute = document.getElementById("wb-gen-route");
    const genRaw = document.getElementById("wb-gen-raw");
    const genSnr = document.getElementById("wb-gen-snr");
    const genGap = document.getElementById("wb-gen-gap");
    const genSvg = document.getElementById("wb-gen-svg");
    const genModeBtns = Array.from(document.querySelectorAll("[data-gen-mode]"));

    if (genRange instanceof HTMLInputElement && genSvg) {
      const pts = [
        { k: "8K", route: 97, raw: 93, snr: "+1.2×" },
        { k: "64K", route: 96, raw: 79, snr: "+2.1×" },
        { k: "256K", route: 94, raw: 61, snr: "+3.4×" },
        { k: "1M", route: 91, raw: 38, snr: "+5.2×" }
      ];
      let curIdx = Number(genRange.value) || 2;
      let showRaw = true;

      const xAt = (i) => 36 + i * 98;
      const yAt = (v) => 104 - ((v - 20) / 85) * 90;

      const drawChart = () => {
        const cur = pts[curIdx] || pts[2];
        if (genVal) genVal.textContent = `${cur.k} tokens`;
        if (genRoute) genRoute.textContent = `${cur.route}%`;
        if (genRaw) genRaw.textContent = `${cur.raw}%`;
        if (genSnr) genSnr.textContent = cur.snr;
        if (genGap) genGap.textContent = `精度差 +${cur.route - cur.raw}%`;

        const rPath = pts.map((p, i) => `${i ? "L" : "M"}${xAt(i)},${yAt(p.route).toFixed(1)}`).join(" ");
        const rArea = `${rPath} L${xAt(3)},104 L${xAt(0)},104 Z`;
        const wPath = pts.map((p, i) => `${i ? "L" : "M"}${xAt(i)},${yAt(p.raw).toFixed(1)}`).join(" ");
        const cx = xAt(curIdx);
        const yr = yAt(cur.route);
        const yw = yAt(cur.raw);

        const grid = [40, 70, 100]
          .map((v) => {
            const y = yAt(v).toFixed(1);
            return `<line x1="28" y1="${y}" x2="344" y2="${y}" stroke="var(--bs-border)" stroke-dasharray="3 3" stroke-width="1"/><text x="24" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="var(--bs-muted)" font-family="var(--bs-font-mono)">${v}%</text>`;
          })
          .join("");

        const xTicks = pts
          .map((p, i) => {
            const active = i === curIdx;
            return `<text x="${xAt(i)}" y="119" text-anchor="middle" font-size="10" font-weight="${active ? "700" : "500"}" fill="${active ? "var(--bs-accent)" : "var(--bs-muted)"}" font-family="var(--bs-font-mono)">${p.k}</text>`;
          })
          .join("");

        const rawLayer = showRaw
          ? `<path d="${wPath}" fill="none" stroke="var(--bs-chart-warn)" stroke-width="2.2" stroke-dasharray="5 3" stroke-linecap="round"/><circle cx="${cx}" cy="${yw.toFixed(1)}" r="4.5" fill="var(--bs-chart-warn)" stroke="var(--bs-surface)" stroke-width="2"/>`
          : "";

        genSvg.innerHTML =
          `<defs><linearGradient id="wb-gen-rg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--bs-accent)" stop-opacity="0.22"/><stop offset="100%" stop-color="var(--bs-accent)" stop-opacity="0.01"/></linearGradient></defs>` +
          grid +
          `<line x1="${cx}" y1="12" x2="${cx}" y2="104" stroke="var(--bs-accent)" stroke-opacity="0.35" stroke-dasharray="3 3" stroke-width="1.2"/>` +
          `<path d="${rArea}" fill="url(#wb-gen-rg)"/>` +
          `<path d="${rPath}" fill="none" stroke="var(--bs-accent)" stroke-width="2.5" stroke-linecap="round"/>` +
          rawLayer +
          `<circle cx="${cx}" cy="${yr.toFixed(1)}" r="5" fill="var(--bs-accent)" stroke="var(--bs-surface)" stroke-width="2"/>` +
          xTicks;
      };

      genRange.addEventListener("input", () => {
        curIdx = Number(genRange.value) || 0;
        drawChart();
      });

      genModeBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          showRaw = btn.getAttribute("data-gen-mode") === "both";
          genModeBtns.forEach((el) => {
            el.setAttribute("aria-pressed", String(el === btn));
          });
          drawChart();
        });
      });

      drawChart();
    }

    const modelLabel = document.getElementById("wb-model-label");
    const modelLogo = document.getElementById("wb-model-logo");
    const modelLevel = document.getElementById("wb-model-level");
    const thinkingInput = document.getElementById("wb-thinking-input");
    const thinkingFill = document.getElementById("wb-thinking-fill");
    const thinkingVal = document.getElementById("wb-thinking-val");
    const thinkingTrack = document.getElementById("wb-thinking-track");

    if (modelTrigger && modelPopover) {
      modelTrigger.addEventListener("click", (event) => {
        event.stopPropagation();
        const nextOpen = modelPopover.hasAttribute("hidden");
        setModelPopoverOpen(nextOpen);
      });

      document.addEventListener("click", (event) => {
        if (modelPopover.hasAttribute("hidden")) return;
        const target = event.target instanceof Node ? event.target : null;
        if (target && !modelPopover.contains(target) && !modelTrigger.contains(target)) {
          setModelPopoverOpen(false);
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !modelPopover.hasAttribute("hidden")) {
          setModelPopoverOpen(false);
          modelTrigger.focus();
        }
      });

      const modelOptions = Array.from(modelPopover.querySelectorAll("[data-wb-model]"));
      modelOptions.forEach((opt) => {
        opt.addEventListener("click", () => {
          const val = opt.getAttribute("data-wb-model") || "";
          modelOptions.forEach((el) => el.setAttribute("aria-selected", String(el === opt)));
          if (modelLabel && val) modelLabel.textContent = opt.querySelector("span")?.textContent || val;
          const logoKey = opt.getAttribute("data-wb-logo") || "";
          if (modelLogo) {
            modelLogo.querySelectorAll("[data-wb-logo]").forEach((logo) => {
              logo.hidden = logo.getAttribute("data-wb-logo") !== logoKey;
            });
          }
        });
      });
    }

    if (thinkingInput instanceof HTMLInputElement && thinkingFill && thinkingVal && thinkingTrack) {
      const levels = [
        { label: "Off", pct: 12, max: false, sparkle: false },
        { label: "Low", pct: 34, max: false, sparkle: false },
        { label: "Med", pct: 58, max: false, sparkle: false },
        { label: "High", pct: 80, max: true, sparkle: false },
        { label: "Max", pct: 100, max: true, sparkle: true }
      ];

      const syncThinking = () => {
        const lv = levels[Number(thinkingInput.value)] || levels[4];
        thinkingFill.style.width = `${lv.pct}%`;
        thinkingVal.textContent = lv.label;
        if (modelLevel) modelLevel.textContent = lv.label;
        thinkingTrack.classList.toggle("is-max", lv.max);
        thinkingTrack.classList.toggle("is-sparkle", lv.sparkle);
      };

      thinkingInput.addEventListener("input", syncThinking);
      syncThinking();
    }
  }

  const copyTimers = new WeakMap();
  let lastAnnounced = "";

  function legacyCopy(text) {
    const field = Object.assign(document.createElement("textarea"), { value: text });
    field.setAttribute("readonly", "");
    field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
    document.body.append(field);
    field.select();
    try {
      return document.execCommand("copy");
    } finally {
      field.remove();
    }
  }

  function reportCopy(button, ok) {
    const tip = button.nextElementSibling;
    clearTimeout(copyTimers.get(button));
    button.removeAttribute("data-copied");
    button.removeAttribute("data-failed");
    let message = ok ? "已复制" : "复制失败";
    if (message === lastAnnounced) message += "\u00A0";
    lastAnnounced = message;

    if (tip) tip.textContent = "";
    void button.offsetWidth;
    button.setAttribute(ok ? "data-copied" : "data-failed", "");
    requestAnimationFrame(() => {
      if (tip) tip.textContent = message;
    });

    copyTimers.set(
      button,
      setTimeout(() => {
        button.removeAttribute("data-copied");
        button.removeAttribute("data-failed");
        if (tip) tip.textContent = "";
      }, 1800)
    );
  }

  async function handleCopy(button, target) {
    const text = target.matches("input, textarea") ? target.value : (target.textContent || "").trim();
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        reportCopy(button, true);
        return;
      }
      throw new Error("Clipboard unavailable");
    } catch {
      reportCopy(button, legacyCopy(text));
    }
  }

  if ("CommandEvent" in window) {
    document.addEventListener(
      "command",
      (event) => {
        if (event.command === "--copy" && event.source && event.target) {
          handleCopy(event.source, event.target);
        }
      },
      true
    );
  } else {
    document.addEventListener("click", (event) => {
      const targetEl = event.target instanceof Element ? event.target : null;
      const button = targetEl?.closest('button[command="--copy"]');
      if (!button) return;
      const targetId = button.getAttribute("commandfor");
      const target = targetId ? document.getElementById(targetId) : null;
      if (target) handleCopy(button, target);
    });
  }

  const tocNav = document.querySelector(".toc-nav");
  if (tocNav) {
    const links = Array.from(tocNav.querySelectorAll('a[href^="#"]'));
    if (CSS.supports("scroll-target-group: auto")) {
      const syncAria = () => {
        const active = tocNav.querySelector("a:target-current");
        links.forEach((link) => {
          link.setAttribute("aria-current", link === active ? "true" : "false");
        });
      };
      syncAria();
      document.addEventListener("scrollend", syncAria, { passive: true });
    } else if (links.length > 0) {
      const headingIds = links.map((l) => l.getAttribute("href").slice(1));
      const headings = headingIds
        .map((id) => document.getElementById(id))
        .filter((el) => Boolean(el));
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              const id = entry.target.getAttribute("id");
              links.forEach((link) => {
                const active = link.getAttribute("href") === `#${id}`;
                link.classList.toggle("target-current", active);
                link.setAttribute("aria-current", String(active));
              });
            }
          }
        },
        { rootMargin: "-20% 0px -65% 0px", threshold: 0 }
      );
      headings.forEach((h) => observer.observe(h));
    }
  }
})();
