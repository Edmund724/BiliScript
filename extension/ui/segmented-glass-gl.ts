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
  trackFill: string;
  trackStroke: string;
  backdropColor: string;
  tabs: SegmentedGlassTabSpec[];
}

export interface SegmentedGlassFrame {
  centerX: number;
  centerY: number;
  halfWidth: number;
  halfHeight: number;
  velocityNorm: number;
  pressAmount: number;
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
  uniform vec2 u_res;
  uniform vec2 u_center;
  uniform vec2 u_halfSize;
  uniform float u_vel;
  uniform float u_scale;
  uniform float u_dpr;
  uniform float u_glyphHalfH;
  uniform float u_press;
  uniform float u_dark;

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

  // Soft diffused sky-blue radial aura behind active lens position
  vec3 sampleWithAura(vec2 uv) {
    vec3 base = texture(u_tex, uv).rgb;
    vec2 px = uv * u_res;
    vec2 rel = (px - u_center) / max(vec2(u_halfSize.x * 1.9, u_halfSize.y * 2.5), vec2(1.0));
    float aura = exp(-dot(rel, rel) * 1.15);
    vec3 skyTint = mix(vec3(0.376, 0.647, 0.980), vec3(0.220, 0.741, 0.973), 0.55);
    float lum = dot(base, vec3(0.299, 0.587, 0.114));
    // Apply softly to background surfaces while keeping foreground text legible
    float surfaceMask = mix(smoothstep(0.18, 0.88, lum), smoothstep(0.72, 0.14, lum), u_dark);
    float auraMix = mix(0.24, 0.20, u_dark);
    return mix(base, mix(base, skyTint, auraMix), aura * surfaceMask);
  }

  void main() {
    vec2 px = v_uv * u_res;
    vec2 p = px - u_center;

    float r = min(u_halfSize.x, u_halfSize.y);
    float halfLen = max(0.0, u_halfSize.x - r);
    float d = sdRoundedBox(p, u_halfSize, r);

    // Outer localized sky-blue radial aura with soft fade before canvas bounds
    vec2 edgeDist = min(px, u_res - px);
    float canvasFade = smoothstep(0.0, max(6.0, 10.0 * u_dpr), min(edgeDist.x, edgeDist.y));
    vec2 relOuter = p / max(vec2(u_halfSize.x * 1.38, u_halfSize.y * 1.48), vec2(1.0));
    float outerAura = exp(-dot(relOuter, relOuter) * 1.65) * canvasFade;
    vec3 skyTint = mix(vec3(0.376, 0.647, 0.980), vec3(0.220, 0.741, 0.973), 0.55);
    float auraAlpha = outerAura * mix(0.14, 0.12, u_dark);

    // Soft diffused floating drop shadow matching reference geometry
    float speedAmt = clamp(abs(u_vel), 0.0, 1.0);
    float lift = max(0.0, 1.0 - u_press * 0.42);
    vec2 shadowShift = vec2(2.0, -(10.0 + speedAmt * 4.5) * lift) * u_scale;
    float dShadow = sdRoundedBox(p - shadowShift, u_halfSize * vec2(0.97, 0.94), r * 0.94);
    float softShadow = 1.0 - smoothstep(-6.0 * u_scale, (28.0 + speedAmt * 10.0) * u_scale, dShadow);
    float contactShadow = 1.0 - smoothstep(-2.0 * u_scale, 9.0 * u_scale, dShadow + 3.0 * u_scale);

    float lightShadowAmt = clamp(softShadow * 0.34 + contactShadow * 0.14, 0.0, 1.0);
    vec3 shadowColor = mix(vec3(0.0, 0.375, 0.79), vec3(0.0, 0.02, 0.06), u_dark);
    float shadowAlpha = mix(
      lightShadowAmt * 0.24,
      clamp(softShadow * 0.38 + contactShadow * 0.22, 0.0, 0.85),
      u_dark
    ) * canvasFade;

    // Premultiplied source-over: drop shadow over outer sky-blue aura
    vec4 outerPremul = vec4(skyTint * auraAlpha, auraAlpha);
    outerPremul = vec4(shadowColor * shadowAlpha, shadowAlpha) + outerPremul * (1.0 - shadowAlpha);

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
    float bezelW = max(1.0, r * 0.78);
    float edgeT = clamp(1.0 + d / bezelW, 0.0, 1.0);

    // True optical convex rim refraction + subtle interior magnification
    // Clamp vertical rim pull strictly outside the centered glyph band so tall CJK text never folds into top/bottom reflections
    float rimProfile = pow(edgeT, 2.05);
    float horizDisp = (26.0 + speedAmt * 6.0) * u_scale;
    float vertClear = max(0.0, r - u_glyphHalfH - 3.5 * u_dpr);
    float vertMaxDisp = max(0.0, vertClear / 1.12 - r * 0.075);
    float vertDisp = min(horizDisp, vertMaxDisp);
    vec2 rimRefract = -grad * rimProfile * vec2(horizDisp, vertDisp) / u_res;
    vec2 coreMag = -p * 0.075 / u_res;

    // Exact RGB chromatic dispersion (1.12 / 1.00 / 0.88) on the curved rim while keeping centered text sharp
    vec2 uvR = clamp(v_uv + coreMag + rimRefract * 1.12, 0.001, 0.999);
    vec2 uvG = clamp(v_uv + coreMag + rimRefract * 1.00, 0.001, 0.999);
    vec2 uvB = clamp(v_uv + coreMag + rimRefract * 0.88, 0.001, 0.999);

    vec3 refracted;
    refracted.r = sampleWithAura(uvR).r;
    refracted.g = sampleWithAura(uvG).g;
    refracted.b = sampleWithAura(uvB).b;

    // Cool crystalline glass body tint & subtle top specular sheen
    vec3 lightBody = refracted * vec3(0.95, 0.99, 1.03) + vec3(0.015, 0.045, 0.075);
    vec3 darkBody = refracted * vec3(1.04, 1.09, 1.16) + vec3(0.025, 0.045, 0.075);
    vec3 glass = mix(refracted, mix(lightBody, darkBody, u_dark), mix(0.28, 0.30, u_dark));

    vec2 normP = p / max(u_halfSize, vec2(1.0));
    float topSheen = smoothstep(0.85, -0.55, normP.x * 0.35 - normP.y * 0.95) * (1.0 - edgeT * 0.45);
    glass = mix(glass, vec3(1.0), topSheen * mix(0.19, 0.11, u_dark));

    // Dual-direction Fresnel rim highlights
    float rimBand = pow(edgeT, 3.2);
    vec2 dirA = normalize(vec2(-0.60, 0.80));
    vec2 dirB = normalize(vec2( 0.60, -0.80));
    float fresnelA = pow(max(0.0, dot(grad, dirA)), 1.45) * rimBand;
    float fresnelB = pow(max(0.0, dot(grad, dirB)), 1.75) * rimBand;

    glass = mix(glass, vec3(0.99, 0.995, 1.0), clamp(fresnelA * mix(0.94, 0.56, u_dark), 0.0, 1.0));
    glass += mix(vec3(0.220, 0.741, 0.973), vec3(0.28, 0.72, 1.0), u_dark) * fresnelB * mix(0.58, 0.44, u_dark);

    // Crisp optical contour bevel
    float strokeBand = smoothstep(0.90, 0.99, edgeT);
    float lightBias = clamp(dot(grad, dirA) * 0.5 + 0.5, 0.0, 1.0);
    vec3 contourLight = mix(vec3(0.58, 0.74, 0.92), vec3(1.0), lightBias);
    vec3 contourDark = mix(vec3(0.26, 0.44, 0.64), vec3(0.86, 0.93, 1.0), lightBias);
    glass = mix(glass, mix(contourLight, contourDark, u_dark), strokeBand * mix(0.58, 0.48, u_dark));
    glass = clamp(glass, 0.0, 1.0);

    // Premultiplied source-over: glass capsule over outer shadow + aura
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
    scene.trackFill,
    scene.trackStroke,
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
  let uTex: WebGLUniformLocation | null = null;
  let uRes: WebGLUniformLocation | null = null;
  let uCenter: WebGLUniformLocation | null = null;
  let uHalfSize: WebGLUniformLocation | null = null;
  let uVel: WebGLUniformLocation | null = null;
  let uScale: WebGLUniformLocation | null = null;
  let uDpr: WebGLUniformLocation | null = null;
  let uGlyphHalfH: WebGLUniformLocation | null = null;
  let uPress: WebGLUniformLocation | null = null;
  let uDark: WebGLUniformLocation | null = null;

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
        uRes = gl.getUniformLocation(program, "u_res");
        uCenter = gl.getUniformLocation(program, "u_center");
        uHalfSize = gl.getUniformLocation(program, "u_halfSize");
        uVel = gl.getUniformLocation(program, "u_vel");
        uScale = gl.getUniformLocation(program, "u_scale");
        uDpr = gl.getUniformLocation(program, "u_dpr");
        uGlyphHalfH = gl.getUniformLocation(program, "u_glyphHalfH");
        uPress = gl.getUniformLocation(program, "u_press");
        uDark = gl.getUniformLocation(program, "u_dark");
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

  function uploadTexture(source: HTMLCanvasElement): boolean {
    if (!gl || destroyed || contextLost) return false;
    if (bgTex) {
      gl.deleteTexture(bgTex);
      bgTex = null;
    }
    const tex = gl.createTexture();
    if (!tex) return false;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    bgTex = tex;
    return true;
  }

  function syncBackdrop(scene: SegmentedGlassScene): boolean {
    if (!supported || !gl || destroyed || contextLost) return false;
    if (scene.trackWidth < 4 || scene.trackHeight < 4 || scene.tabs.length === 0) return false;

    const dpr = Math.min(Math.max(win.devicePixelRatio || 1, 1), 2);
    const key = buildSceneKey(scene, dpr);
    if (key === lastSceneKey && bgTex) return true;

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
    ctx.fillStyle = scene.trackFill;
    ctx.fill();
    if (scene.trackStroke) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = scene.trackStroke;
      ctx.stroke();
    }

    ctx.font = scene.font;
    ctx.fillStyle = scene.textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const textYOffset = 0.5 * (scene.trackHeight / 86.0);
    for (const tab of scene.tabs) {
      if (!tab.label) continue;
      ctx.fillText(
        tab.label,
        SEGMENTED_GLASS_BLEED.left + tab.centerX,
        SEGMENTED_GLASS_BLEED.top + tab.centerY + textYOffset
      );
    }
    ctx.restore();

    gl.viewport(0, 0, pixelWidth, pixelHeight);
    if (!uploadTexture(offscreen)) return false;
    lastSceneKey = key;
    return true;
  }

  function render(frame: SegmentedGlassFrame): boolean {
    if (!supported || !gl || !program || !vao || !bgTex || destroyed || contextLost) return false;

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
    gl.uniform2f(uRes, pixelWidth, pixelHeight);
    gl.uniform2f(uCenter, lensX, lensY);
    gl.uniform2f(uHalfSize, halfW, halfH);
    gl.uniform1f(uVel, frame.velocityNorm);
    gl.uniform1f(uScale, scale);
    gl.uniform1f(uDpr, currentDpr);
    gl.uniform1f(uGlyphHalfH, currentGlyphHalfHPx);
    gl.uniform1f(uPress, frame.pressAmount);
    gl.uniform1f(uDark, currentDark ? 1.0 : 0.0);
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
        if (vao) gl.deleteVertexArray(vao);
        if (program) gl.deleteProgram(program);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
      }
    }
    bgTex = null;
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
