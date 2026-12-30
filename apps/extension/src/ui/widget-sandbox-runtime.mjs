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
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--detail);cursor:pointer}
@media (pointer:coarse){button,.btn,select,input[type=range],.tab{min-height:44px}}
@media (hover:hover){button:hover,.btn:hover{border-color:var(--primary)}}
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
canvas,svg{display:block;max-width:100%;height:auto}
@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
@media (forced-colors: active){:root{--background:Canvas!important;--card:Canvas!important;--card-border:CanvasText!important;--border:CanvasText!important;--foreground:CanvasText!important;--muted-foreground:GrayText!important;--primary:Highlight!important;--primary-foreground:HighlightText!important}.card,button,.btn,input,select,textarea,.badge,.meter,.tab[aria-selected=true],.tab[data-active=true]{border-color:CanvasText}button,.btn{background:ButtonFace;color:ButtonText}.btn-primary,button[data-active=true],.meter>span{background:Highlight;color:HighlightText}}
}`;

export const WIDGET_SANDBOX_BOOTSTRAP_JS = String.raw`(() => {
  const doc = document.documentElement;
  const widgetId = new URLSearchParams(location.search).get('widgetId') || doc.dataset.widgetId;
  const root = document.getElementById('root');
  const listeners = new Set();
  let state = {};
  let initialized = false;
  let hostPort = null;
  let lastHeight = 0;
  let lastOverflowX = false;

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
    }
  };

  window.biliscriptSeek = seconds => {
    if (!Number.isFinite(seconds) || seconds < 0) return false;
    post('biliscript-widget:seek', { seconds: seconds || 0 });
    return true;
  };

  window.addEventListener('error', event => fail(event.error || event.message));
  window.addEventListener('unhandledrejection', event => fail(event.reason));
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
    if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(root);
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
    } else if (message.type === 'biliscript-widget:time' && Number.isFinite(message.seconds) && message.seconds >= 0) {
      for (const notify of [...listeners]) notify(message.seconds);
    }
  });
  post('biliscript-widget:ready');
})();`;
