export const SEGMENTED_GLASS_BLEED = {
  top: 14,
  right: 24,
  bottom: 28,
  left: 24
} as const;

export interface SegmentedGlassTabSpec {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  label: string;
}

export interface SegmentedGlassScene {
  trackWidth: number;
  trackHeight: number;
  trackRadius: number;
  borderLeft: number;
  borderTop: number;
  fontSizePx: number;
  dark: boolean;
  font: string;
  textColor: string;
  activeTextColor?: string;
  trackFill: string;
  trackStroke: string;
  restIndicatorFill: string;
  backdropColor: string;
  tabs: SegmentedGlassTabSpec[];
}

export interface SegmentedGlassFrame {
  centerX: number;
  centerY: number;
  activeCenterX: number;
  activeWidth: number;
  halfWidth: number;
  halfHeight: number;
  velocityNorm: number;
  pressAmount: number;
  glassAmount: number;
}

export interface SegmentedGlassRenderer {
  readonly supported: boolean;
  syncBackdrop(scene: SegmentedGlassScene): boolean;
  render(frame: SegmentedGlassFrame): boolean;
  clear(): void;
  destroy(): void;
}

const FULLSCREEN_VS = `#version 300 es
  const vec2 POS[3] = vec2[3](
    vec2(-1.0, -1.0),
    vec2( 3.0, -1.0),
    vec2(-1.0,  3.0)
  );
  out vec2 v_uv;
  void main() {
    vec2 p = POS[gl_VertexID];
    v_uv = p * 0.5 + 0.5;
    gl_Position = vec4(p, 0.0, 1.0);
  }
`;

const GLASS_LENS_FS = `#version 300 es
  precision highp float;
  in vec2 v_uv;
  out vec4 outColor;

  uniform sampler2D u_tex;
  uniform sampler2D u_fgTex;
  uniform vec2 u_res;
  uniform vec2 u_center;
  uniform vec2 u_halfSize;
  uniform vec3 u_activeSlot;
  uniform float u_vel;
  uniform float u_scale;
  uniform float u_dpr;
  uniform float u_glyphHalfH;
  uniform float u_press;
  uniform float u_dark;
  uniform float u_glass;
  uniform vec3 u_restColor;

  float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  vec2 gradCapsule(vec2 p, float halfLen) {
    vec2 q = p;
    q.x -= clamp(q.x, -halfLen, halfLen);
    float len = length(q);
    return len > 1e-4 ? (q / len) : vec2(0.0, 1.0);
  }

  void main() {
    vec2 px = v_uv * u_res;
    vec2 p = px - u_center;

    float g = clamp(u_glass, 0.0, 1.0);
    float frost = 1.0 - g;

    float r = min(u_halfSize.x, u_halfSize.y);
    float halfLen = max(0.0, u_halfSize.x - r);
    float d = sdRoundedBox(p, u_halfSize, r);

    vec2 edgeDist = min(px, u_res - px);
    float canvasFade = smoothstep(0.0, max(6.0, 10.0 * u_dpr), min(edgeDist.x, edgeDist.y));

    float speedAmt = clamp(abs(u_vel), 0.0, 1.0);
    float lift = max(0.0, 1.0 - u_press * 0.42);
    vec2 shadowShift = vec2(1.5, -(8.0 + speedAmt * 4.0) * lift) * u_scale;
    float dShadow = sdRoundedBox(p - shadowShift, u_halfSize * vec2(0.97, 0.94), r * 0.94);
    float softShadow = 1.0 - smoothstep(-5.0 * u_scale, (24.0 + speedAmt * 9.0) * u_scale, dShadow);
    float contactShadow = 1.0 - smoothstep(-2.0 * u_scale, 8.0 * u_scale, dShadow + 2.5 * u_scale);

    float lightShadowAmt = clamp(softShadow * 0.28 + contactShadow * 0.14, 0.0, 1.0);
    vec3 shadowColor = mix(vec3(0.06, 0.09, 0.16), vec3(0.0, 0.01, 0.03), u_dark);
    float shadowAlpha = mix(
      lightShadowAmt * 0.24,
      clamp(softShadow * 0.36 + contactShadow * 0.20, 0.0, 0.78),
      u_dark
    ) * canvasFade * g;

    vec4 outerPremul = vec4(shadowColor * shadowAlpha, shadowAlpha);

    float aa = max(1.0, 1.15 * u_scale);
    float inside = 1.0 - smoothstep(-aa, aa, d);
    if (inside <= 0.001) {
      if (outerPremul.a <= 0.001) {
        outColor = vec4(0.0);
        return;
      }
      outColor = clamp(outerPremul, 0.0, 1.0);
      return;
    }

    vec2 grad = gradCapsule(p, halfLen);
    float bezelW = max(1.0, r * 0.56);
    float bevelW = min(1.25 * u_dpr, bezelW * 0.25);
    float bevel = smoothstep(-bevelW, 0.0, d);
    float edgeT = clamp(1.0 + (d + bevelW) / bezelW, 0.0, 1.0);
    float rimProfile = pow(edgeT, 3.5) * (1.0 - 0.85 * bevel);
    float magnification = 0.065 * g * (1.0 - smoothstep(0.0, 1.0, edgeT));
    float dispersion = 0.04 * g;

    // Limit compression across CJK strokes and keep all colour samples clear of text in the top and bottom rims.
    vec2 core = p * (1.0 - magnification);
    float glyphBand = u_glyphHalfH + 3.5 * u_dpr;
    float maxDisp = (14.0 + speedAmt * 4.0) * u_scale * g;
    float horizDisp = maxDisp * mix(0.28, 1.0, smoothstep(0.0, glyphBand, abs(core.y)));
    float vertDisp = min(maxDisp, max(0.0, abs(core.y) - glyphBand) / (1.0 + dispersion));
    vec2 rimRefract = -grad * rimProfile * vec2(horizDisp, vertDisp) / u_res;
    vec2 uv = (u_center + core) / u_res + rimRefract;
    vec3 refracted = texture(u_tex, uv).rgb;
    if (edgeT > 0.0) {
      vec2 spread = rimRefract * dispersion;
      vec2 fringe = vec2(textureLod(u_tex, uv + spread, 0.0).r, textureLod(u_tex, uv - spread, 0.0).b);
      refracted.rb = mix(refracted.rb, fringe, 0.65);
    }

    vec3 lightBody = refracted * vec3(1.01, 1.015, 1.02) + vec3(0.025, 0.028, 0.035);
    vec3 darkBody = refracted * vec3(1.06, 1.07, 1.09) + vec3(0.035, 0.038, 0.045);
    vec3 glass = mix(refracted, mix(lightBody, darkBody, u_dark), mix(0.24, 0.28, u_dark) * g);

    float innerShade = smoothstep(0.48, 1.0, edgeT) * (1.0 - bevel);
    glass = mix(glass, shadowColor, innerShade * mix(0.10, 0.12, u_dark) * g);

    vec2 normP = p / max(u_halfSize, vec2(1.0));
    float topSheen = (1.0 - smoothstep(-0.55, 0.85, normP.x * 0.35 - normP.y * 0.95)) * (1.0 - edgeT * 0.45);
    glass = mix(glass, vec3(1.0), topSheen * mix(0.20, 0.12, u_dark) * g);

    float facing = dot(grad, vec2(-0.60, 0.80));
    float rimBand = mix(0.38 * rimProfile, 1.0, bevel);
    float fresnelA = smoothstep(0.25, 1.0, facing) * rimBand;
    float fresnelB = smoothstep(0.25, 1.0, -facing) * rimBand;

    glass = mix(glass, vec3(1.0), clamp(fresnelA * mix(0.95, 0.60, u_dark) * g, 0.0, 1.0));
    glass += mix(vec3(0.88, 0.94, 1.0), vec3(0.74, 0.84, 0.98), u_dark) * fresnelB * mix(0.32, 0.26, u_dark) * g;

    float lightBias = facing * 0.5 + 0.5;
    vec3 contourLight = mix(vec3(0.76, 0.80, 0.86), vec3(1.0), lightBias);
    vec3 contourDark = mix(vec3(0.38, 0.42, 0.48), vec3(0.90, 0.94, 0.99), lightBias);
    glass = mix(glass, mix(contourLight, contourDark, u_dark), bevel * mix(0.56, 0.48, u_dark) * g);

    glass = mix(glass, u_restColor, frost);
    // The Y flip puts the selected row at v=0. Apply lighting before the premultiplied text to retain the theme colour.
    float row = step(u_activeSlot.y, abs(uv.x * u_res.x - u_activeSlot.x));
    float labelY = clamp((uv.y * u_res.y - u_center.y) / u_activeSlot.z + 0.5, 0.0, 1.0);
    vec4 fg = texture(u_fgTex, vec2(uv.x, (labelY + row) * 0.5));
    glass = fg.rgb + glass * (1.0 - fg.a);
    glass = clamp(glass, 0.0, 1.0);

    vec4 finalPremul = vec4(glass * inside, inside) + outerPremul * (1.0 - inside);
    outColor = clamp(finalPremul, 0.0, 1.0);
  }
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function isTransparentPaint(color: string): boolean {
  const normalized = color.trim().toLowerCase();
  return normalized === "" || normalized === "transparent" || normalized === "rgba(0, 0, 0, 0)";
}

function drawTabLabels(
  ctx: CanvasRenderingContext2D,
  scene: SegmentedGlassScene,
  fillColor: string,
  rowOffset: number
): void {
  ctx.font = scene.font;
  ctx.fillStyle = fillColor;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const textYOffset = 0.5 * (scene.trackHeight / 86.0);
  for (const tab of scene.tabs) {
    if (!tab.label) continue;
    ctx.fillText(
      tab.label,
      SEGMENTED_GLASS_BLEED.left + tab.centerX,
      rowOffset + tab.centerY + textYOffset
    );
  }
}

function resolveRestColorRgb(doc: Document, scene: SegmentedGlassScene): [number, number, number] {
  const fallback: [number, number, number] = scene.dark ? [0.22, 0.24, 0.27] : [0.92, 0.93, 0.94];
  try {
    const sample = doc.createElement("canvas");
    sample.width = 1;
    sample.height = 1;
    const ctx = sample.getContext("2d");
    if (!ctx || typeof ctx.getImageData !== "function") return fallback;
    ctx.fillStyle = scene.dark ? "#161d29" : "#f8fbff";
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = scene.backdropColor;
    ctx.fillRect(0, 0, 1, 1);
    if (!isTransparentPaint(scene.trackFill)) {
      ctx.fillStyle = scene.trackFill;
      ctx.fillRect(0, 0, 1, 1);
    }
    ctx.fillStyle = scene.restIndicatorFill;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    if (!data || data.length < 4 || (data[3] ?? 0) === 0) return fallback;
    return [(data[0] ?? 0) / 255, (data[1] ?? 0) / 255, (data[2] ?? 0) / 255];
  } catch {
    return fallback;
  }
}

function buildSceneKey(scene: SegmentedGlassScene, dpr: number): string {
  const tabsKey = scene.tabs
    .map((tab) => `${tab.label}:${tab.centerX.toFixed(1)},${tab.centerY.toFixed(1)}`)
    .join("|");
  return [
    scene.trackWidth.toFixed(1),
    scene.trackHeight.toFixed(1),
    scene.trackRadius.toFixed(1),
    scene.borderLeft.toFixed(1),
    scene.borderTop.toFixed(1),
    scene.fontSizePx.toFixed(1),
    dpr.toFixed(2),
    scene.dark ? "1" : "0",
    scene.font,
    scene.textColor,
    scene.activeTextColor ?? scene.textColor,
    scene.trackFill,
    scene.trackStroke,
    scene.restIndicatorFill,
    scene.backdropColor,
    tabsKey
  ].join(";");
}

export function createSegmentedGlassRenderer(
  canvas: HTMLCanvasElement,
  win: Window,
  options: { onContextLost?: () => void } = {}
): SegmentedGlassRenderer {
  let gl: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let bgTex: WebGLTexture | null = null;
  let fgTex: WebGLTexture | null = null;
  let uTex: WebGLUniformLocation | null = null;
  let uFgTex: WebGLUniformLocation | null = null;
  let uRes: WebGLUniformLocation | null = null;
  let uCenter: WebGLUniformLocation | null = null;
  let uHalfSize: WebGLUniformLocation | null = null;
  let uActiveSlot: WebGLUniformLocation | null = null;
  let uVel: WebGLUniformLocation | null = null;
  let uScale: WebGLUniformLocation | null = null;
  let uDpr: WebGLUniformLocation | null = null;
  let uGlyphHalfH: WebGLUniformLocation | null = null;
  let uPress: WebGLUniformLocation | null = null;
  let uDark: WebGLUniformLocation | null = null;
  let uGlass: WebGLUniformLocation | null = null;
  let uRestColor: WebGLUniformLocation | null = null;

  let destroyed = false;
  let contextLost = false;
  let supported = false;
  let lastSceneKey = "";
  let pixelWidth = 2;
  let pixelHeight = 2;
  let cssHeight = 2;
  let currentDpr = 1;
  let currentDark = false;
  let currentTrackHeightPx = 86;
  let currentGlyphHalfHPx = 8;
  let restColorRgb: [number, number, number] = [0.92, 0.93, 0.94];

  try {
    const context = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      failIfMajorPerformanceCaveat: true
    });
    if (context) {
      const compiled = linkProgram(context, FULLSCREEN_VS, GLASS_LENS_FS);
      const createdVao = compiled ? context.createVertexArray() : null;
      if (compiled && createdVao) {
        gl = context;
        program = compiled;
        vao = createdVao;
        uTex = gl.getUniformLocation(program, "u_tex");
        uFgTex = gl.getUniformLocation(program, "u_fgTex");
        uRes = gl.getUniformLocation(program, "u_res");
        uCenter = gl.getUniformLocation(program, "u_center");
        uHalfSize = gl.getUniformLocation(program, "u_halfSize");
        uActiveSlot = gl.getUniformLocation(program, "u_activeSlot");
        uVel = gl.getUniformLocation(program, "u_vel");
        uScale = gl.getUniformLocation(program, "u_scale");
        uDpr = gl.getUniformLocation(program, "u_dpr");
        uGlyphHalfH = gl.getUniformLocation(program, "u_glyphHalfH");
        uPress = gl.getUniformLocation(program, "u_press");
        uDark = gl.getUniformLocation(program, "u_dark");
        uGlass = gl.getUniformLocation(program, "u_glass");
        uRestColor = gl.getUniformLocation(program, "u_restColor");
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        supported = true;
      } else if (compiled) {
        context.deleteProgram(compiled);
      }
    }
  } catch {
    supported = false;
  }

  const handleContextLost = (event: Event): void => {
    event.preventDefault();
    contextLost = true;
    supported = false;
    options.onContextLost?.();
  };
  canvas.addEventListener("webglcontextlost", handleContextLost);

  function createUploadedTexture(source: HTMLCanvasElement): WebGLTexture | null {
    if (!gl || destroyed || contextLost) return null;
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return tex;
  }

  function syncBackdrop(scene: SegmentedGlassScene): boolean {
    if (!supported || !gl || destroyed || contextLost) return false;
    if (scene.trackWidth < 4 || scene.trackHeight < 4 || scene.tabs.length === 0) return false;

    const dpr = Math.min(Math.max(win.devicePixelRatio || 1, 1), 2);
    const key = buildSceneKey(scene, dpr);
    if (key === lastSceneKey && bgTex && fgTex) return true;

    const totalCssW = scene.trackWidth + SEGMENTED_GLASS_BLEED.left + SEGMENTED_GLASS_BLEED.right;
    const totalCssH = scene.trackHeight + SEGMENTED_GLASS_BLEED.top + SEGMENTED_GLASS_BLEED.bottom;
    const targetPxW = Math.max(2, Math.round(totalCssW * dpr));
    const targetPxH = Math.max(2, Math.round(totalCssH * dpr));

    canvas.style.left = `${-(SEGMENTED_GLASS_BLEED.left + scene.borderLeft)}px`;
    canvas.style.top = `${-(SEGMENTED_GLASS_BLEED.top + scene.borderTop)}px`;
    canvas.style.width = `${totalCssW}px`;
    canvas.style.height = `${totalCssH}px`;

    if (canvas.width !== targetPxW || canvas.height !== targetPxH) {
      canvas.width = targetPxW;
      canvas.height = targetPxH;
    }
    pixelWidth = targetPxW;
    pixelHeight = targetPxH;
    cssHeight = totalCssH;
    currentDpr = dpr;
    currentDark = scene.dark;
    currentTrackHeightPx = Math.max(12, scene.trackHeight * dpr);
    currentGlyphHalfHPx = Math.max(4, scene.fontSizePx * 0.58 * dpr);

    const doc = canvas.ownerDocument;
    const offscreen = doc.createElement("canvas");
    offscreen.width = targetPxW;
    offscreen.height = targetPxH;
    const ctx = offscreen.getContext("2d");
    if (!ctx) return false;

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = scene.dark ? "#161d29" : "#f8fbff";
    ctx.fillRect(0, 0, totalCssW, totalCssH);
    ctx.fillStyle = scene.backdropColor;
    ctx.fillRect(0, 0, totalCssW, totalCssH);

    drawRoundedRectPath(
      ctx,
      SEGMENTED_GLASS_BLEED.left + 0.5,
      SEGMENTED_GLASS_BLEED.top + 0.5,
      Math.max(2, scene.trackWidth - 1),
      Math.max(2, scene.trackHeight - 1),
      Math.max(1, scene.trackRadius - 0.5)
    );
    if (!isTransparentPaint(scene.trackFill)) {
      ctx.fillStyle = scene.trackFill;
      ctx.fill();
    }
    if (scene.trackStroke) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = scene.trackStroke;
      ctx.stroke();
    }

    ctx.restore();

    const labelDpr = Math.max(2, dpr * 1.5);
    const fgOffscreen = doc.createElement("canvas");
    fgOffscreen.width = Math.round(totalCssW * labelDpr);
    fgOffscreen.height = 2 * Math.round(scene.trackHeight * labelDpr);
    const fgCtx = fgOffscreen.getContext("2d");
    if (!fgCtx) return false;

    fgCtx.scale(fgOffscreen.width / totalCssW, fgOffscreen.height / (2 * scene.trackHeight));
    drawTabLabels(fgCtx, scene, scene.textColor, 0);
    drawTabLabels(fgCtx, scene, scene.activeTextColor || scene.textColor, scene.trackHeight);

    gl.viewport(0, 0, pixelWidth, pixelHeight);
    const nextBgTex = createUploadedTexture(offscreen);
    if (!nextBgTex) return false;
    const nextFgTex = createUploadedTexture(fgOffscreen);
    if (!nextFgTex) {
      gl.deleteTexture(nextBgTex);
      return false;
    }
    if (bgTex) gl.deleteTexture(bgTex);
    if (fgTex) gl.deleteTexture(fgTex);
    bgTex = nextBgTex;
    fgTex = nextFgTex;
    restColorRgb = resolveRestColorRgb(doc, scene);
    lastSceneKey = key;
    return true;
  }

  function render(frame: SegmentedGlassFrame): boolean {
    if (!supported || !gl || !program || !vao || !bgTex || !fgTex || destroyed || contextLost) return false;

    const lensX = (SEGMENTED_GLASS_BLEED.left + frame.centerX) * currentDpr;
    const lensY = (cssHeight - (SEGMENTED_GLASS_BLEED.top + frame.centerY)) * currentDpr;
    const halfW = Math.max(2, frame.halfWidth * currentDpr);
    const halfH = Math.max(2, frame.halfHeight * currentDpr);
    const scale = currentTrackHeightPx / 86.0;

    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, bgTex);
    gl.uniform1i(uTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, fgTex);
    gl.uniform1i(uFgTex, 1);
    gl.uniform2f(uRes, pixelWidth, pixelHeight);
    gl.uniform2f(uCenter, lensX, lensY);
    gl.uniform2f(uHalfSize, halfW, halfH);
    gl.uniform3f(
      uActiveSlot,
      (SEGMENTED_GLASS_BLEED.left + frame.activeCenterX) * currentDpr,
      frame.activeWidth * currentDpr * 0.5,
      currentTrackHeightPx
    );
    gl.uniform1f(uVel, frame.velocityNorm);
    gl.uniform1f(uScale, scale);
    gl.uniform1f(uDpr, currentDpr);
    gl.uniform1f(uGlyphHalfH, currentGlyphHalfHPx);
    gl.uniform1f(uPress, frame.pressAmount);
    gl.uniform1f(uDark, currentDark ? 1.0 : 0.0);
    gl.uniform1f(uGlass, frame.glassAmount);
    gl.uniform3f(uRestColor, restColorRgb[0], restColorRgb[1], restColorRgb[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  function clear(): void {
    if (!gl || destroyed || contextLost) return;
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    canvas.removeEventListener("webglcontextlost", handleContextLost);
    if (gl && !contextLost) {
      try {
        if (bgTex) gl.deleteTexture(bgTex);
        if (fgTex) gl.deleteTexture(fgTex);
        if (vao) gl.deleteVertexArray(vao);
        if (program) gl.deleteProgram(program);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
      }
    }
    bgTex = null;
    fgTex = null;
    vao = null;
    program = null;
    gl = null;
    supported = false;
  }

  return {
    get supported(): boolean {
      return supported && !destroyed && !contextLost;
    },
    syncBackdrop,
    render,
    clear,
    destroy
  };
}
