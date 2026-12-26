import type * as ThreeNamespace from "three";

/** Normalized RGB color triple with components in `0..1`. `0..1` 범위의 정규화된 RGB 색상 3요소. */
export interface NormalizedRgb {
  r: number;
  g: number;
  b: number;
}

/** Palette driving the 3D lava lamp wax gradient, under-glow, and specular sheen. 3D 라바 램프의 왁스 그라데이션, 하단 발광, 광택을 결정하는 팔레트. */
export interface LavaPalette {
  cool: NormalizedRgb;
  warm: NormalizedRgb;
  glow: NormalizedRgb;
}

interface LavaBlob3D {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  baseRadius: number;
  heat: number;
  speed: number;
  phase: number;
}

interface PointerState {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  vx: number;
  vy: number;
  active: boolean;
  strength: number;
}

interface PulseState {
  energy: number;
}

const MAX_BLOBS = 9;
const IDLE_FRAME_INTERVAL_MS = 28;
const ACTIVE_FRAME_INTERVAL_MS = 16;

const DEFAULT_PALETTE: LavaPalette = {
  cool: { r: 0.48, g: 0.22, b: 0.82 },
  warm: { r: 0.96, g: 0.32, b: 0.48 },
  glow: { r: 1.0, g: 0.68, b: 0.42 },
};

const VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision mediump float;

varying vec2 vUv;

uniform vec2 uResolution;
uniform vec4 uBlobs[${MAX_BLOBS}];
uniform vec3 uCoolColor;
uniform vec3 uWarmColor;
uniform vec3 uGlowColor;
uniform vec2 uTilt;

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

float mapScene(vec3 p) {
  float d = 10.0;
  for (int i = 0; i < ${MAX_BLOBS}; i++) {
    vec4 b = uBlobs[i];
    if (b.w > 0.001) {
      float sphereDist = length(p - b.xyz) - b.w;
      d = smin(d, sphereDist, 0.26);
    }
  }
  return d;
}

vec3 calcNormal(vec3 p) {
  const float e = 0.004;
  vec2 h = vec2(e, -e);
  return normalize(
    h.xyy * mapScene(p + h.xyy) +
    h.yyx * mapScene(p + h.yyx) +
    h.yxy * mapScene(p + h.yxy) +
    h.xxx * mapScene(p + h.xxx)
  );
}

void main() {
  float aspect = uResolution.y / max(uResolution.x, 1.0);
  vec2 uv = (vUv * 2.0 - 1.0);
  uv.y *= aspect;

  vec3 ro = vec3(uTilt.x * 0.18, uTilt.y * 0.14, 2.7);
  vec3 rd = normalize(vec3(uv.x - uTilt.x * 0.06, uv.y - uTilt.y * 0.05, -2.5));

  float t = 0.0;
  float minDist = 10.0;
  bool hit = false;

  for (int i = 0; i < 36; i++) {
    vec3 p = ro + rd * t;
    float d = mapScene(p);
    minDist = min(minDist, d);
    if (d < 0.003) {
      hit = true;
      break;
    }
    t += d * 0.92;
    if (t > 5.5) break;
  }

  if (!hit) {
    float halo = smoothstep(0.14, 0.0, minDist) * 0.18;
    vec3 haloCol = mix(uCoolColor, uWarmColor, smoothstep(aspect, -aspect, uv.y));
    gl_FragColor = vec4(haloCol, halo);
    return;
  }

  vec3 p = ro + rd * t;
  vec3 n = calcNormal(p);
  vec3 v = -rd;

  float verticalHeat = smoothstep(aspect * 0.85, -aspect * 0.95, p.y);
  vec3 waxBase = mix(uCoolColor, uWarmColor, verticalHeat);

  // Bottom bulb warm illumination
  vec3 bulbDir = normalize(vec3(0.0, -aspect - 0.6, 0.5) - p);
  float bulbWrap = clamp((dot(n, bulbDir) + 0.55) / 1.55, 0.0, 1.0);

  // Soft overhead ambient key light
  vec3 keyDir = normalize(vec3(-0.45, 0.65, 0.85));
  float keyDiff = max(dot(n, keyDir), 0.0);

  // Subsurface wax glow + glossy specular highlight
  float fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.4);
  vec3 halfVec = normalize(keyDir + v);
  float spec = pow(max(dot(n, halfVec), 0.0), 28.0);

  vec3 color = waxBase * (0.42 + 0.45 * keyDiff);
  color += mix(uWarmColor, uGlowColor, verticalHeat) * bulbWrap * (0.35 + 0.5 * verticalHeat);
  color += mix(uWarmColor, uGlowColor, 0.65) * fresnel * 0.48;
  color += vec3(1.0, 0.94, 0.98) * spec * 0.42;

  float edgeSoft = smoothstep(0.0, 0.22, max(dot(n, v), 0.0));
  float alpha = mix(0.72, 0.96, edgeSoft);

  gl_FragColor = vec4(color, alpha);
}
`;

/**
 * Clamps a numeric value to the inclusive `[min, max]` range.
 * 숫자를 `[min, max]` 닫힌 구간으로 제한함.
 *
 * @param value - Input value. 입력 값.
 * @param min - Lower bound. 하한.
 * @param max - Upper bound. 상한.
 * @returns Clamped value. 제한된 값.
 */
function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Linearly blends two normalized RGB colors by factor `t`.
 * 두 정규화 RGB 색상을 비율 `t`로 선형 보간함.
 *
 * @param a - Start color. 시작 색상.
 * @param b - End color. 끝 색상.
 * @param t - Blend factor in `[0, 1]`. `[0, 1]` 범위의 혼합 비율.
 * @returns Blended RGB color. 혼합된 RGB 색상.
 */
function mixRgb(a: NormalizedRgb, b: NormalizedRgb, t: number): NormalizedRgb {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

/**
 * Parses a 3-digit or 6-digit hex color body (without leading `#`) into normalized RGB.
 * 선행 `#`을 제외한 3자리 또는 6자리 16진수 색상을 정규화 RGB로 파싱함.
 *
 * @param hex - Hex string without `#`. `#`을 제외한 16진수 문자열.
 * @returns Normalized RGB triple, or null when invalid. 정규화된 RGB 3요소, 유효하지 않으면 null.
 */
function parseHexColor(hex: string): NormalizedRgb | null {
  let expanded: string | null = null;
  if (hex.length === 3) {
    expanded = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  } else if (hex.length >= 6) {
    expanded = hex.slice(0, 6);
  }
  if (!expanded) return null;
  const r = Number.parseInt(expanded.slice(0, 2), 16);
  const g = Number.parseInt(expanded.slice(2, 4), 16);
  const b = Number.parseInt(expanded.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return { r: r / 255, g: g / 255, b: b / 255 };
}

/**
 * Parses a hex (`#rgb` / `#rrggbb`) or `rgb(...)` CSS color string into normalized RGB.
 * 16진수(`#rgb` / `#rrggbb`) 또는 `rgb(...)` CSS 색상 문자열을 정규화 RGB로 파싱함.
 *
 * @param raw - Raw CSS color string. 원본 CSS 색상 문자열.
 * @returns Normalized RGB triple, or null when unsupported. 정규화된 RGB 3요소, 미지원 형식이면 null.
 */
function parseCssColor(raw: string): NormalizedRgb | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("#")) {
    return parseHexColor(trimmed.slice(1));
  }

  const rgbMatch = /^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/.exec(trimmed);
  if (!rgbMatch) return null;
  return {
    r: clamp(Number.parseInt(rgbMatch[1], 10), 0, 255) / 255,
    g: clamp(Number.parseInt(rgbMatch[2], 10), 0, 255) / 255,
    b: clamp(Number.parseInt(rgbMatch[3], 10), 0, 255) / 255,
  };
}

/**
 * Reads the active RisuAI theme variables from an element and derives a vibrant 3D lava palette.
 * 요소에서 활성 RisuAI 테마 변수를 읽어 생동감 있는 3D 라바 램프 팔레트를 생성함.
 *
 * @param element - Host element to read computed styles from. 계산된 스타일을 읽을 호스트 요소.
 * @returns Theme-harmonized lava lamp palette. 테마와 조화로운 라바 램프 팔레트.
 */
export function resolveThemeLavaPalette(element: HTMLElement): LavaPalette {
  const styles = window.getComputedStyle(element);
  const accent = parseCssColor(styles.getPropertyValue("--risu-theme-selected"));
  const warmVar = parseCssColor(styles.getPropertyValue("--risu-theme-draculared"));

  const cool = accent
    ? mixRgb(DEFAULT_PALETTE.cool, accent, 0.25)
    : DEFAULT_PALETTE.cool;
  const warm = warmVar
    ? mixRgb(DEFAULT_PALETTE.warm, warmVar, 0.35)
    : DEFAULT_PALETTE.warm;
  const glow = mixRgb(warm, DEFAULT_PALETTE.glow, 0.55);

  return { cool, warm, glow };
}

/**
 * Creates the initial set of 3D lava wax droplets distributed across the lamp volume.
 * 램프 공간 전체에 고르게 분산된 3D 라바 왁스 방울 초기 집합을 생성함.
 *
 * @param aspect - Vertical aspect ratio (`height / width`). 세로 종횡비 (`높이 / 너비`).
 * @returns Initial 3D blob array. 초기 3D 방울 배열.
 */
function createInitialBlobs(aspect: number): LavaBlob3D[] {
  const halfH = Math.min(aspect, 3.2);
  return [
    { x: -0.36, y: -halfH * 0.68, z: 0.12, vx: 0.04, vy: 0.2, vz: 0.02, radius: 0.28, baseRadius: 0.28, heat: 0.9, speed: 0.95, phase: 0.8 },
    { x: 0.36, y: -halfH * 0.42, z: -0.14, vx: -0.05, vy: 0.16, vz: -0.02, radius: 0.24, baseRadius: 0.24, heat: 0.8, speed: 0.88, phase: 1.9 },
    { x: -0.1, y: -halfH * 0.12, z: 0.16, vx: 0.03, vy: 0.14, vz: -0.01, radius: 0.26, baseRadius: 0.26, heat: 0.72, speed: 0.84, phase: 3.1 },
    { x: 0.24, y: halfH * 0.14, z: -0.1, vx: -0.04, vy: -0.1, vz: 0.02, radius: 0.21, baseRadius: 0.21, heat: 0.36, speed: 1.02, phase: 4.3 },
    { x: -0.4, y: halfH * 0.44, z: 0.12, vx: 0.04, vy: -0.16, vz: -0.02, radius: 0.23, baseRadius: 0.23, heat: 0.22, speed: 0.92, phase: 5.1 },
    { x: 0.38, y: halfH * 0.68, z: -0.12, vx: -0.03, vy: -0.18, vz: 0.02, radius: 0.19, baseRadius: 0.19, heat: 0.14, speed: 1.1, phase: 1.4 },
    { x: -0.22, y: halfH * 0.72, z: -0.08, vx: 0.05, vy: -0.14, vz: 0.01, radius: 0.18, baseRadius: 0.18, heat: 0.18, speed: 1.05, phase: 2.7 },
    { x: 0.08, y: -halfH * 0.76, z: 0.08, vx: -0.04, vy: 0.18, vz: -0.01, radius: 0.2, baseRadius: 0.2, heat: 0.86, speed: 1.08, phase: 3.8 },
    { x: -0.44, y: halfH * 0.04, z: -0.06, vx: 0.03, vy: 0.08, vz: 0.01, radius: 0.17, baseRadius: 0.17, heat: 0.62, speed: 1.14, phase: 0.4 },
  ];
}

/**
 * Three.js WebGL 3D raymarched SDF lava lamp engine with mouse and touch interaction.
 * 마우스 및 터치 상호작용을 지원하는 Three.js WebGL 3D 레이마칭 SDF 라바 램프 엔진.
 */
export class LavaLampEngine {
  private readonly renderer: ThreeNamespace.WebGLRenderer;
  private readonly scene: ThreeNamespace.Scene;
  private readonly camera: ThreeNamespace.OrthographicCamera;
  private readonly geometry: ThreeNamespace.PlaneGeometry;
  private readonly material: ThreeNamespace.ShaderMaterial;
  private readonly blobUniforms: ThreeNamespace.Vector4[];
  private readonly resolutionUniform: ThreeNamespace.Vector2;
  private readonly tiltUniform: ThreeNamespace.Vector2;
  private readonly coolUniform: ThreeNamespace.Vector3;
  private readonly warmUniform: ThreeNamespace.Vector3;
  private readonly glowUniform: ThreeNamespace.Vector3;
  private readonly blobs: LavaBlob3D[];
  private readonly pointer: PointerState = {
    x: 0,
    y: 0,
    targetX: 0,
    targetY: 0,
    vx: 0,
    vy: 0,
    active: false,
    strength: 0,
  };
  private readonly pulse: PulseState = { energy: 0 };
  private aspect = 2.6;
  private lastFrameTime = 0;
  private rafId: number | null = null;
  private running = false;
  private disposed = false;

  constructor(
    THREE: typeof ThreeNamespace,
    canvas: HTMLCanvasElement,
    palette: LavaPalette,
    size: { width: number; height: number },
  ) {
    const safeWidth = Math.max(size.width, 1);
    const safeHeight = Math.max(size.height, 1);
    this.aspect = clamp(safeHeight / safeWidth, 1.2, 4.0);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(safeWidth, safeHeight, false);

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.geometry = new THREE.PlaneGeometry(2, 2);

    this.blobUniforms = Array.from(
      { length: MAX_BLOBS },
      () => new THREE.Vector4(0, 0, 0, 0),
    );
    this.resolutionUniform = new THREE.Vector2(safeWidth, safeHeight);
    this.tiltUniform = new THREE.Vector2(0, 0);
    this.coolUniform = new THREE.Vector3(palette.cool.r, palette.cool.g, palette.cool.b);
    this.warmUniform = new THREE.Vector3(palette.warm.r, palette.warm.g, palette.warm.b);
    this.glowUniform = new THREE.Vector3(palette.glow.r, palette.glow.g, palette.glow.b);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uResolution: { value: this.resolutionUniform },
        uBlobs: { value: this.blobUniforms },
        uCoolColor: { value: this.coolUniform },
        uWarmColor: { value: this.warmUniform },
        uGlowColor: { value: this.glowUniform },
        uTilt: { value: this.tiltUniform },
      },
    });

    this.scene.add(new THREE.Mesh(this.geometry, this.material));
    this.blobs = createInitialBlobs(this.aspect);
    this.syncUniforms();
  }

  /**
   * Resizes the WebGL canvas and updates the vertical aspect ratio.
   * WebGL 캔버스 크기와 세로 종횡비를 갱신함.
   *
   * @param width - Host width in CSS pixels. CSS 픽셀 단위 호스트 너비.
   * @param height - Host height in CSS pixels. CSS 픽셀 단위 호스트 높이.
   */
  resize(width: number, height: number): void {
    if (this.disposed || width <= 0 || height <= 0) return;
    this.aspect = clamp(height / width, 1.2, 4.0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(width, height, false);
    this.resolutionUniform.set(width, height);
  }

  /**
   * Updates normalized pointer coordinates (`0..1`) for mouse or touch interaction.
   * 마우스 또는 터치 상호작용을 위한 정규화 포인터 좌표(`0..1`)를 갱신함.
   *
   * @param nx - Normalized horizontal position (`0` left .. `1` right). 정규화 가로 위치.
   * @param ny - Normalized vertical position (`0` top .. `1` bottom). 정규화 세로 위치.
   * @param active - Whether a pointer is currently engaging the sidebar. 포인터 상호작용 활성 여부.
   */
  setPointer(nx: number, ny: number, active: boolean): void {
    this.pointer.targetX = (clamp(nx, 0, 1) * 2 - 1) * 0.92;
    this.pointer.targetY = (1 - clamp(ny, 0, 1) * 2) * this.aspect * 0.94;
    this.pointer.active = active;
  }

  /**
   * Releases active pointer interaction so the interactive 3D droplet gently fades out.
   * 활성 포인터 상호작용을 해제해 인터랙티브 3D 방울이 부드럽게 사라지도록 함.
   */
  clearPointer(): void {
    this.pointer.active = false;
  }

  /**
   * Emits a 3D thermal ripple impulse at the normalized pointer location.
   * 정규화된 포인터 위치에서 3D 열 파동 임펄스를 발생시킴.
   *
   * @param nx - Normalized horizontal position. 정규화된 가로 위치.
   * @param ny - Normalized vertical position. 정규화된 세로 위치.
   */
  triggerPulse(nx: number, ny: number): void {
    this.setPointer(nx, ny, true);
    this.pulse.energy = 1;
    const px = this.pointer.targetX;
    const py = this.pointer.targetY;

    for (const blob of this.blobs) {
      const dx = blob.x - px;
      const dy = blob.y - py;
      const dz = blob.z;
      const dist = Math.hypot(dx, dy, dz) + 0.08;
      if (dist < 1.5) {
        const push = (1.5 - dist) * 0.78;
        blob.vx += (dx / dist) * push;
        blob.vy += (dy / dist) * push + 0.08;
        blob.vz += (dz / dist) * push * 0.5;
        blob.heat = clamp(blob.heat + 0.16, 0, 1);
      }
    }
  }

  /**
   * Starts the WebGL animation loop if not already running.
   * WebGL 애니메이션 루프가 실행 중이 아니면 시작함.
   */
  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.lastFrameTime = performance.now();
    this.rafId = window.requestAnimationFrame(this.tickFrame);
  }

  /**
   * Pauses the animation loop without disposing GPU resources.
   * GPU 리소스를 해제하지 않고 애니메이션 루프를 일시 중지함.
   */
  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /**
   * Renders one static frame for reduced-motion environments.
   * 동작 줄이기 설정 환경을 위해 정적 프레임 하나를 렌더링함.
   */
  renderStaticFrame(): void {
    if (this.disposed) return;
    this.syncUniforms();
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Stops animation and frees all Three.js GPU resources.
   * 애니메이션을 중지하고 모든 Three.js GPU 리소스를 해제함.
   */
  dispose(): void {
    this.stop();
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
    this.renderer.dispose();
  }

  private readonly tickFrame = (now: number): void => {
    if (!this.running || this.disposed) return;
    const minInterval =
      this.pointer.active || this.pointer.strength > 0.05 || this.pulse.energy > 0.05
        ? ACTIVE_FRAME_INTERVAL_MS
        : IDLE_FRAME_INTERVAL_MS;
    const elapsedMs = now - this.lastFrameTime;
    if (elapsedMs >= minInterval) {
      const dt = Math.min(elapsedMs / 1000, 0.05);
      this.lastFrameTime = now;
      this.stepPhysics(dt);
      this.syncUniforms();
      this.renderer.render(this.scene, this.camera);
    }
    this.rafId = window.requestAnimationFrame(this.tickFrame);
  };

  private stepPointer(dt: number): void {
    const follow = Math.min(1, dt * 10);
    const nextX = this.pointer.x + (this.pointer.targetX - this.pointer.x) * follow;
    const nextY = this.pointer.y + (this.pointer.targetY - this.pointer.y) * follow;
    this.pointer.vx = (nextX - this.pointer.x) / Math.max(dt, 0.008);
    this.pointer.vy = (nextY - this.pointer.y) / Math.max(dt, 0.008);
    this.pointer.x = nextX;
    this.pointer.y = nextY;

    const targetStrength = this.pointer.active ? 1 : 0;
    this.pointer.strength += (targetStrength - this.pointer.strength) * Math.min(1, dt * 6);
    this.pulse.energy = Math.max(0, this.pulse.energy - dt * 2.4);

    const targetTiltX = this.pointer.active ? clamp(this.pointer.x, -1, 1) : 0;
    const targetTiltY = this.pointer.active
      ? clamp(this.pointer.y / Math.max(this.aspect, 1), -1, 1)
      : 0;
    const tiltFollow = Math.min(1, dt * 4);
    this.tiltUniform.x += (targetTiltX - this.tiltUniform.x) * tiltFollow;
    this.tiltUniform.y += (targetTiltY - this.tiltUniform.y) * tiltFollow;
  }

  private applyBlobSeparation(dt: number): void {
    for (let i = 0; i < this.blobs.length; i += 1) {
      const a = this.blobs[i];
      for (let j = i + 1; j < this.blobs.length; j += 1) {
        const b = this.blobs[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dz = a.z - b.z;
        const dist = Math.hypot(dx, dy, dz) + 0.001;
        const minDist = (a.baseRadius + b.baseRadius) * 1.18;
        if (dist < minDist) {
          const repel = (minDist - dist) * 0.42 * dt;
          const fx = (dx / dist) * repel;
          const fy = (dy / dist) * repel;
          const fz = (dz / dist) * repel;
          a.vx += fx;
          a.vy += fy;
          a.vz += fz;
          b.vx -= fx;
          b.vy -= fy;
          b.vz -= fz;
        }
      }
    }
  }

  private applyPointerForce(blob: LavaBlob3D, dt: number): void {
    if (this.pointer.strength <= 0.05) return;
    const dx = blob.x - this.pointer.x;
    const dy = blob.y - this.pointer.y;
    const dist = Math.hypot(dx, dy) + 0.06;
    const influenceRadius = 0.88 + blob.radius;
    if (dist >= influenceRadius) return;

    const factor = (1 - dist / influenceRadius) * this.pointer.strength;
    const speedBoost = 1 + Math.min(Math.hypot(this.pointer.vx, this.pointer.vy), 6) * 0.35;
    const repel = factor * 2.2 * speedBoost;
    blob.vx += ((dx / dist) * repel + this.pointer.vx * factor * 0.45) * dt;
    blob.vy += ((dy / dist) * repel + this.pointer.vy * factor * 0.45) * dt;
    blob.vz += (blob.z >= 0 ? 1 : -1) * factor * 0.35 * dt;
  }

  private stepBlob(blob: LavaBlob3D, dt: number): void {
    blob.phase += dt * 0.8 * blob.speed;
    blob.radius = blob.baseRadius * (1 + Math.sin(blob.phase) * 0.06);

    const limitY = this.aspect * 0.86;
    if (blob.y < -limitY * 0.65) {
      blob.heat = clamp(blob.heat + dt * 0.25, 0, 1);
    } else if (blob.y > limitY * 0.65) {
      blob.heat = clamp(blob.heat - dt * 0.25, 0, 1);
    }

    const buoyancy = (blob.heat - 0.5) * 0.42 * blob.speed;
    blob.vy += buoyancy * dt;
    blob.vx += Math.sin(blob.phase * 0.7 + blob.y * 2.2) * 0.1 * dt;
    blob.vz += (-blob.z * 0.4 + Math.cos(blob.phase * 0.6) * 0.06) * dt;

    this.applyPointerForce(blob, dt);

    const damping = Math.exp(-dt * 1.15);
    blob.vx *= damping;
    blob.vy *= damping;
    blob.vz *= damping;

    blob.x += blob.vx * dt;
    blob.y += blob.vy * dt;
    blob.z += blob.vz * dt;

    if (blob.x < -0.72) {
      blob.x = -0.72;
      blob.vx = Math.abs(blob.vx) * 0.7;
    } else if (blob.x > 0.72) {
      blob.x = 0.72;
      blob.vx = -Math.abs(blob.vx) * 0.7;
    }

    if (blob.y < -limitY) {
      blob.y = -limitY;
      blob.vy = Math.abs(blob.vy) * 0.45;
    } else if (blob.y > limitY) {
      blob.y = limitY;
      blob.vy = -Math.abs(blob.vy) * 0.45;
    }

    blob.z = clamp(blob.z, -0.32, 0.32);
  }

  private stepPhysics(dt: number): void {
    this.stepPointer(dt);
    this.applyBlobSeparation(dt);
    for (const blob of this.blobs) {
      this.stepBlob(blob, dt);
    }
  }

  private syncUniforms(): void {
    for (let i = 0; i < this.blobs.length; i += 1) {
      const b = this.blobs[i];
      this.blobUniforms[i].set(b.x, b.y, b.z, b.radius);
    }
  }
}
