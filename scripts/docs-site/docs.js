(() => {
  const THEME_KEY = "biliscript-docs-theme";
  const PALETTE_KEY = "biliscript-docs-palette";
  const colorMeta = document.querySelector('meta[name="color-scheme"]');
  const root = document.documentElement;

  function getEffectiveScheme() {
    const content = colorMeta?.getAttribute("content") || "light dark";
    if (content === "light" || content === "dark") return content;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyScheme(value) {
    if (!colorMeta) return;
    colorMeta.setAttribute("content", value);
  }

  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const current = getEffectiveScheme();
      const target = current === "dark" ? "light" : "dark";
      const system = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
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

  function applyPalette(palette) {
    const next = palette === "editorial" ? "editorial" : "flyme";
    root.setAttribute("data-palette", next);
    document.querySelectorAll("[data-palette-option]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-palette-option") === next));
    });
  }

  document.querySelectorAll("[data-palette-option]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-palette-option") || "flyme";
      applyPalette(target);
      try {
        localStorage.setItem(PALETTE_KEY, target);
      } catch (_) {}
    });
  });

  applyPalette(root.getAttribute("data-palette") || "flyme");

  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY) {
      applyScheme(event.newValue === "light" || event.newValue === "dark" ? event.newValue : "light dark");
    } else if (event.key === PALETTE_KEY) {
      applyPalette(event.newValue || "flyme");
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
    const chromeUrl = installCta.getAttribute("data-chrome-url");
    const edgeUrl = installCta.getAttribute("data-edge-url");
    const firefoxUrl = installCta.getAttribute("data-firefox-url");
    if (/\bEdg\//.test(ua) && edgeUrl) {
      installCta.href = edgeUrl;
      installCta.textContent = "前往 Edge 应用市场安装";
    } else if (/\bFirefox\//.test(ua) && firefoxUrl) {
      installCta.href = firefoxUrl;
      installCta.textContent = "前往 Firefox 附加组件安装";
    } else if (/\bChrome\//.test(ua) && chromeUrl) {
      installCta.href = chromeUrl;
      installCta.textContent = "前往 Chrome 应用商店安装";
    } else {
      installCta.href = "#quickstart";
      installCta.removeAttribute("target");
      installCta.removeAttribute("rel");
      installCta.textContent = "选择浏览器安装扩展";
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
      }
    });
    enhanceModalDialog(drawer, drawerCloseBtn, () => {
      drawerOpenBtn.setAttribute("aria-expanded", "false");
    });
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
      });
    });
    enhanceModalDialog(lightbox, lightboxClose);
  }

  function bindTabGroup({ tabSelector, panelSelector, keyAttr, panelAttr }) {
    const tabs = Array.from(document.querySelectorAll(tabSelector));
    const panels = Array.from(document.querySelectorAll(panelSelector));
    if (tabs.length === 0 || panels.length === 0) return;

    function selectTab(nextTab, moveFocus) {
      const key = nextTab.getAttribute(keyAttr);
      tabs.forEach((tab) => {
        const active = tab === nextTab;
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
      if (moveFocus) {
        nextTab.focus();
      }
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => selectTab(tab, false));
      tab.addEventListener("keydown", (event) => {
        let nextIndex = -1;
        if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = tabs.length - 1;
        if (nextIndex >= 0) {
          event.preventDefault();
          selectTab(tabs[nextIndex], true);
        }
      });
    });

    panels.forEach((panel) => {
      panel.addEventListener("beforematch", () => {
        const key = panel.getAttribute(panelAttr);
        const tab = tabs.find((t) => t.getAttribute(keyAttr) === key);
        if (tab) selectTab(tab, false);
      });
    });
  }

  bindTabGroup({
    tabSelector: "[data-wb-tab]",
    panelSelector: "[data-wb-panel]",
    keyAttr: "data-wb-tab",
    panelAttr: "data-wb-panel"
  });

  bindTabGroup({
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
        address: "bilibili.com/video/BV1zwWh61E8D",
        controlLabel: "B 站播放器 · 双语字幕叠层",
        authorMeta: "极客访谈室 · 42.7 万次观看",
        panelAuthor: "UP 主：极客访谈室"
      },
      youtube: {
        address: "youtube.com/watch?v=9xK2mN8pQ4E",
        controlLabel: "YouTube 播放器 · 双语字幕叠层",
        authorMeta: "Systems Roundtable · 427K views",
        panelAuthor: "频道：Systems Roundtable"
      }
    };

    document.querySelectorAll("[data-wb-site-btn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const site = btn.getAttribute("data-wb-site-btn") === "youtube" ? "youtube" : "bilibili";
        const profile = siteProfiles[site];
        workbench.setAttribute("data-wb-site", site);
        document.querySelectorAll("[data-wb-site-btn]").forEach((el) => {
          el.setAttribute("aria-pressed", String(el === btn));
        });
        if (addressText) addressText.textContent = profile.address;
        if (controlSiteLabel) controlSiteLabel.textContent = profile.controlLabel;
        if (videoAuthor) videoAuthor.textContent = profile.authorMeta;
        if (panelAuthor) panelAuthor.textContent = profile.panelAuthor;
      });
    });

    const seekTriggers = Array.from(document.querySelectorAll("[data-wb-seek]"));
    seekTriggers.forEach((trigger) => {
      trigger.addEventListener("click", () => {
        const time = trigger.getAttribute("data-time") || "00:00";
        const pct = trigger.getAttribute("data-pct") || "8%";
        const zh = trigger.getAttribute("data-zh") || "";
        const en = trigger.getAttribute("data-en") || "";
        const chapter = trigger.getAttribute("data-chapter") || "";

        if (playerClock) playerClock.textContent = `${time} / 15:00`;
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
