export const WIDGET_SANDBOX_BASE_CSS = `@layer {
*,*::before,*::after{box-sizing:border-box}
html{scrollbar-gutter:stable;scrollbar-width:thin}
body{margin:0;color:var(--foreground);font:var(--biliscript-primitive-font-size-14)/1.45 var(--font-sans);overflow-wrap:anywhere}
#root{padding:var(--detail) 0;display:flow-root}
:root[data-mode=expanded] #root{padding:var(--related)}
h1,h2,h3,h4,p{margin:0 0 var(--related)}
h1,h2,h3{font-size:var(--biliscript-primitive-font-size-16);font-weight:600}
.muted{color:var(--muted-foreground);font-size:var(--biliscript-primitive-font-size-12)}
.mono,.num{font-family:var(--font-mono);font-variant-numeric:tabular-nums}
.card,button,.btn,input,select,textarea{corner-shape:var(--biliscript-corner-shape);background:var(--card);border:1px solid var(--border);max-width:100%}
.card{border-color:var(--card-border);border-radius:var(--biliscript-radius-md);padding:var(--item)}
.row,.col,.grid{display:flex;gap:var(--related)}
.row>*,.col>*,.grid>*{min-width:0}
.row{align-items:center;flex-wrap:wrap}
.col{flex-direction:column}
.between{justify-content:space-between}
.grid{display:grid}
button,.btn,input,select,textarea{color:inherit;font:inherit;min-width:0;border-radius:var(--biliscript-radius-sm);padding:var(--detail) var(--related)}
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--detail);cursor:pointer;touch-action:manipulation}
@media(pointer:coarse){button,.btn,select,input[type=range],.tab{min-height:44px}}
@media(hover:hover){button:hover,.btn:hover{border-color:var(--primary)}}
.btn-primary,button[data-active=true]{background:var(--primary);color:var(--primary-foreground)}
input{accent-color:var(--primary)}
input[type=range]{padding:0;border:0;background:transparent}
.table-wrap{overflow-x:auto;max-width:100%}
table{width:100%;border-collapse:collapse;font-size:var(--biliscript-primitive-font-size-12)}
th,td{padding:var(--detail) var(--related);border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{color:var(--muted-foreground);font-weight:600;white-space:nowrap}
.badge{display:inline-flex;align-items:center;gap:var(--detail);padding:2px var(--related);border:1px solid var(--border);border-radius:var(--biliscript-radius-pill);background:var(--card);color:var(--muted-foreground);font-size:var(--biliscript-primitive-font-size-12);white-space:nowrap}
.badge-primary{border-color:var(--primary);color:var(--primary)}
.badge-success{border-color:var(--success);color:var(--success)}
.badge-warning{border-color:var(--warning);color:var(--warning)}
.badge-error{border-color:var(--error);color:var(--error)}
.meter{height:8px;border-radius:var(--biliscript-radius-pill);background:var(--card);border:1px solid var(--border);overflow:hidden}
.meter>span{display:block;height:100%;background:var(--primary);border-radius:var(--biliscript-radius-pill);transition:width .16s ease}
.tabs{display:flex;gap:var(--detail);overflow-x:auto;border-bottom:1px solid var(--border);padding-bottom:var(--detail)}
.tab{flex:0 0 auto;border-color:transparent;background:transparent;color:var(--muted-foreground)}
.tab[aria-selected=true],.tab[data-active=true]{background:var(--card);border-color:var(--border);color:var(--foreground)}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
canvas,svg{display:block;max-width:100%;height:auto;touch-action:pan-y}
html.bs-paused *,html.bs-paused ::before,html.bs-paused ::after{animation-play-state:paused!important}
@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
@media (forced-colors: active){:root{--background:Canvas!important;--card:Canvas!important;--card-border:CanvasText!important;--border:CanvasText!important;--foreground:CanvasText!important;--muted-foreground:GrayText!important;--primary:Highlight!important;--primary-foreground:HighlightText!important}.card,button,.btn,input,select,textarea,.badge,.meter,.tab[aria-selected=true],.tab[data-active=true]{border-color:CanvasText}button,.btn{background:ButtonFace;color:ButtonText}.btn-primary,button[data-active=true],.meter>span{background:Highlight;color:HighlightText}}
}`;

export const WIDGET_SANDBOX_BOOTSTRAP_JS = String.raw`(() => {
  const doc = document.documentElement;
  const widgetId = new URLSearchParams(location.search).get('widgetId') || doc.dataset.widgetId;
  const root = document.getElementById('root');
  const listeners = new Set();
  const visibilityListeners = new Set();
  const canvasCleanups = new Set();
  let state = {};
  let initialized = false;
  let hostPort = null;
  let lastHeight = 0;
  let lastOverflowX = false;
  let paused = false;
  let rootResizeObserver = null;

  function post(type, payload) {
    window.parent.postMessage({ widgetId, type, ...payload }, '*');
  }

  function sendPrivate(type, payload) {
    if (!hostPort) return false;
    try {
      hostPort.postMessage({ widgetId, type, ...payload });
      return true;
    } catch {
      return false;
    }
  }

  function fail(error) {
    const message = String(error?.message || error || '交互工具运行失败');
    post('biliscript-widget:error', { message: message.slice(0, 240) });
  }

  function isHost(source) {
    if (!source) return false;
    if (source === window.parent) return true;
    try {
      return source === window.parent.opener;
    } catch {
      return false;
    }
  }

  window.biliscript = {
    get state() {
      return { ...state };
    },
    setState(values) {
      if (Object.prototype.toString.call(values) !== '[object Object]') return false;
      const next = { ...values };
      if (!Object.values(next).every(v => Number.isFinite(v) || typeof v === 'string' || typeof v === 'boolean')) return false;
      if (!sendPrivate('biliscript-widget:state', { state: next })) return false;
      state = next;
      return true;
    },
    onTimeChange(callback) {
      if (!hostPort || typeof callback !== 'function') return () => {};
      if (!listeners.size && !sendPrivate('biliscript-widget:watch', { enabled: true })) return () => {};
      const notify = seconds => callback(seconds);
      listeners.add(notify);
      return () => {
        if (listeners.delete(notify) && !listeners.size) sendPrivate('biliscript-widget:watch', { enabled: false });
      };
    },
    get visibility() {
      return paused ? 'paused' : 'visible';
    },
    get paused() {
      return paused;
    },
    onVisibilityChange(callback) {
      if (typeof callback !== 'function') return () => {};
      const notify = detail => callback(detail);
      visibilityListeners.add(notify);
      return () => {
        visibilityListeners.delete(notify);
      };
    },
    observeCanvas
  };

  function cleanupObservers() {
    if (rootResizeObserver) {
      try {
        rootResizeObserver.disconnect();
      } catch {}
      rootResizeObserver = null;
    }
    for (const dispose of [...canvasCleanups]) dispose();
  }

  function applyVisibility(nextPaused) {
    const isPaused = Boolean(nextPaused);
    if (paused === isPaused) return;
    paused = isPaused;
    const visibility = paused ? 'paused' : 'visible';
    doc.classList.toggle('bs-paused', paused);
    doc.dataset.visibility = visibility;
    const detail = { visibility, paused };
    for (const notify of [...visibilityListeners]) {
      try {
        notify(detail);
      } catch (error) {
        fail(error);
      }
    }
    window.dispatchEvent(new CustomEvent('biliscript:visibility', { detail }));
  }

  function observeCanvas(canvas, draw) {
    if (!canvas || typeof canvas.getContext !== 'function' || typeof draw !== 'function') return () => {};
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => {};
    const fallbackWidth = Number(canvas.getAttribute('width')) || 0;
    const fallbackHeight = Number(canvas.getAttribute('height')) || 0;
    const prevStyleWidth = canvas.style?.width || '';
    const prevStyleAspectRatio = canvas.style?.aspectRatio || '';
    let lockedWidth = false;
    let lockedAspect = false;
    let disposed = false;
    let observer = null;
    let mediaQuery = null;
    let mediaHandler = null;
    let lastDpr = -1;

    function readDpr() {
      const raw = Number(window.devicePixelRatio);
      return Number.isFinite(raw) && raw > 0 ? raw : 1;
    }

    function readSize(entry) {
      const box = entry?.contentRect;
      if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
      const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0) return { width: rect.width, height: rect.height };
      if (canvas.clientWidth > 0 && canvas.clientHeight > 0) return { width: canvas.clientWidth, height: canvas.clientHeight };
      return { width: fallbackWidth > 0 ? fallbackWidth : 0, height: fallbackHeight > 0 ? fallbackHeight : 0 };
    }

    function render(entry) {
      if (disposed) return;
      const { width, height } = readSize(entry);
      if (!width || !height) return;
      const dpr = readDpr();
      const deviceBox = entry?.devicePixelContentBoxSize?.[0];
      const pixelWidth = deviceBox && deviceBox.inlineSize > 0
        ? Math.max(1, Math.round(deviceBox.inlineSize))
        : Math.max(1, Math.round(width * dpr));
      const pixelHeight = deviceBox && deviceBox.blockSize > 0
        ? Math.max(1, Math.round(deviceBox.blockSize))
        : Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight || dpr !== lastDpr) {
        const before = canvas.style && typeof canvas.getBoundingClientRect === 'function'
          ? canvas.getBoundingClientRect()
          : null;
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        lastDpr = dpr;
        if (before && before.width > 0 && before.height > 0) {
          const after = canvas.getBoundingClientRect();
          if (!lockedWidth && !prevStyleWidth && after && after.width > 0 && Math.abs(after.width - before.width) > 1) {
            canvas.style.width = before.width + 'px';
            lockedWidth = true;
          }
          if (!lockedAspect && !prevStyleAspectRatio && after && after.height > 0 && Math.abs(after.height - before.height) > 1) {
            canvas.style.aspectRatio = before.width + ' / ' + before.height;
            lockedAspect = true;
          }
        }
      }
      if (typeof ctx.setTransform === 'function') {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      draw(ctx, { width, height, dpr });
    }

    function clearDprListener() {
      if (!mediaQuery || !mediaHandler) return;
      try {
        if (typeof mediaQuery.removeEventListener === 'function') {
          mediaQuery.removeEventListener('change', mediaHandler);
        } else if (typeof mediaQuery.removeListener === 'function') {
          mediaQuery.removeListener(mediaHandler);
        }
      } catch {}
      mediaQuery = null;
      mediaHandler = null;
    }

    function bindDprListener() {
      clearDprListener();
      if (disposed || typeof window.matchMedia !== 'function') return;
      let mq = null;
      try {
        mq = window.matchMedia('(resolution: ' + readDpr() + 'dppx)');
      } catch {
        return;
      }
      if (!mq) return;
      const onChange = () => {
        if (disposed) return;
        bindDprListener();
        render();
      };
      try {
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', onChange);
        } else if (typeof mq.addListener === 'function') {
          mq.addListener(onChange);
        } else {
          return;
        }
        mediaQuery = mq;
        mediaHandler = onChange;
      } catch {}
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      clearDprListener();
      if (observer) {
        try {
          observer.disconnect();
        } catch {}
        observer = null;
      }
      if (canvas.style) {
        if (lockedWidth) {
          canvas.style.width = prevStyleWidth;
          lockedWidth = false;
        }
        if (lockedAspect) {
          canvas.style.aspectRatio = prevStyleAspectRatio;
          lockedAspect = false;
        }
      }
      canvasCleanups.delete(dispose);
    }

    canvasCleanups.add(dispose);
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(entries => {
        if (disposed) return;
        const entry = Array.isArray(entries) ? entries[entries.length - 1] : null;
        render(entry);
      });
      observer.observe(canvas);
    }
    bindDprListener();
    render();
    return dispose;
  }

  window.biliscriptSeek = seconds => {
    if (!Number.isFinite(seconds) || seconds < 0) return false;
    post('biliscript-widget:seek', { seconds: seconds || 0 });
    return true;
  };

  window.addEventListener('error', event => fail(event.error || event.message));
  window.addEventListener('unhandledrejection', event => fail(event.reason));
  window.addEventListener('pagehide', () => {
    cleanupObservers();
    visibilityListeners.clear();
    listeners.clear();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    document.activeElement?.blur?.();
    post('biliscript-widget:escape');
  });

  function applyTheme(message) {
    const theme = message.theme === 'dark' ? 'dark' : 'light';
    const palette = message.palette === 'editorial' ? 'editorial' : 'flyme';
    doc.dataset.theme = theme;
    doc.dataset.palette = palette;
    doc.classList.toggle('dark', theme === 'dark');
    const tokens = {};
    for (const [key, value] of Object.entries(message.tokens || {})) {
      if (!key.startsWith('--')) continue;
      tokens[key] = String(value);
      doc.style.setProperty(key, tokens[key]);
    }
    return { theme, palette, tokens };
  }

  function measure() {
    const height = Math.ceil(Math.max(root.scrollHeight, root.getBoundingClientRect().height));
    const overflowX = root.scrollWidth > root.clientWidth + 1 || doc.scrollWidth > doc.clientWidth + 1;
    if (height === lastHeight && overflowX === lastOverflowX) return;
    lastHeight = height;
    lastOverflowX = overflowX;
    post('biliscript-widget:resize', { height, overflowX });
  }

  function mount(html) {
    cleanupObservers();
    const template = document.createElement('template');
    template.innerHTML = html;
    for (const node of template.content.querySelectorAll('link,iframe,object,embed,base,meta,script[src]')) {
      node.remove();
    }
    const scripts = [];
    for (const node of template.content.querySelectorAll('script')) {
      const type = (node.getAttribute('type') || '').split(';')[0].trim().toLowerCase();
      if (type && type !== 'text/javascript' && type !== 'application/javascript') continue;
      scripts.push(node.textContent);
      node.remove();
    }
    root.replaceChildren(template.content);
    for (const code of scripts) {
      const script = document.createElement('script');
      script.textContent = code;
      root.appendChild(script);
    }
    measure();
    if (typeof ResizeObserver === 'function') {
      rootResizeObserver = new ResizeObserver(measure);
      rootResizeObserver.observe(root);
    }
    if (typeof requestAnimationFrame !== 'function') return;
    let pending = false;
    function scheduleMeasure() {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        measure();
      });
    }
    root.addEventListener('input', scheduleMeasure, true);
    root.addEventListener('click', scheduleMeasure, true);
    requestAnimationFrame(() => {
      measure();
      if (!root.getClientRects().length || (!root.innerText.trim() && !Array.from(root.children).some(node => node.getBoundingClientRect().height > 0))) {
        fail('工具没有显示内容，请检查绘制逻辑。');
      }
    });
  }

  window.addEventListener('message', event => {
    const message = event.data;
    if (!widgetId || !isHost(event.source) || !message || message.widgetId !== widgetId) return;
    if (!initialized) {
      if (message.type !== 'biliscript-widget:init' || typeof message.html !== 'string') return;
      initialized = true;
      hostPort = event.ports?.[0] ?? null;
      state = message.state || {};
      paused = false;
      doc.classList.toggle('bs-paused', false);
      doc.dataset.visibility = 'visible';
      applyTheme(message);
      doc.dataset.mode = message.expanded ? 'expanded' : 'inline';
      mount(message.html);
      return;
    }
    if (message.type === 'biliscript-widget:theme') {
      window.dispatchEvent(new CustomEvent('themechange', { detail: applyTheme(message) }));
    } else if (message.type === 'biliscript-widget:mode') {
      const mode = message.expanded ? 'expanded' : 'inline';
      if (doc.dataset.mode !== mode) {
        doc.dataset.mode = mode;
        measure();
      }
    } else if (message.type === 'biliscript-widget:visibility' && typeof message.paused === 'boolean') {
      applyVisibility(message.paused);
    } else if (message.type === 'biliscript-widget:time' && Number.isFinite(message.seconds) && message.seconds >= 0) {
      for (const notify of [...listeners]) notify(message.seconds);
    }
  });
  post('biliscript-widget:ready');
})();`;
