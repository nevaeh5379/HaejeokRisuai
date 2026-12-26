/** Configuration parameters for the 1D elastic border string simulation. 1D 탄성 경계선 줄 시뮬레이션의 설정 매개변수. */
export interface ElasticStringConfig {
  nodeCount: number;
  maxDisplacement: number;
  tension: number;
  restoring: number;
  damping: number;
}

const DEFAULT_CONFIG: ElasticStringConfig = {
  nodeCount: 25,
  maxDisplacement: 26,
  tension: 190,
  restoring: 42,
  damping: 5.2,
};

const SLEEP_THRESHOLD = 0.04;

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
 * Lightweight 1D spring-mass wave simulation for an interactive elastic sidebar border.
 * 인터랙티브 탄성 사이드바 경계선을 위한 경량 1D 스프링-질점 파동 시뮬레이션.
 */
export class ElasticBorderPhysics {
  private readonly config: ElasticStringConfig;
  private readonly displacements: Float32Array;
  private readonly velocities: Float32Array;
  private readonly accelerations: Float32Array;

  constructor(config: Partial<ElasticStringConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    const n = this.config.nodeCount;
    this.displacements = new Float32Array(n);
    this.velocities = new Float32Array(n);
    this.accelerations = new Float32Array(n);
  }

  /**
   * Applies a localized lateral impulse (pluck) at normalized vertical position `ny`.
   * 정규화된 세로 위치 `ny`에 국소적인 가로 충격(튕김)을 가함.
   *
   * @param ny - Normalized vertical position (`0` top .. `1` bottom). 정규화 세로 위치.
   * @param impulse - Lateral velocity impulse in pixels per second. 초당 픽셀 단위의 가로 속도 충격.
   * @param spread - Normalized vertical spread radius of the pluck. 튕김이 퍼지는 정규화 세로 반경.
   */
  pluck(ny: number, impulse: number, spread = 0.14): void {
    const n = this.config.nodeCount;
    const clampedY = clamp(ny, 0.04, 0.96);
    const clampedImpulse = clamp(impulse, -520, 520);
    const invTwoSigmaSq = 1 / (2 * spread * spread);

    for (let i = 1; i < n - 1; i += 1) {
      const nodeY = i / (n - 1);
      const dy = nodeY - clampedY;
      const weight = Math.exp(-(dy * dy) * invTwoSigmaSq);
      if (weight > 0.01) {
        this.velocities[i] = clamp(
          this.velocities[i] + clampedImpulse * weight,
          -620,
          620,
        );
      }
    }
  }

  /**
   * Advances the string physics by `dt` seconds and reports whether motion is still active.
   * 줄 물리를 `dt`초만큼 진행하고 아직 움직임이 남아 있는지 반환함.
   *
   * @param dt - Elapsed time in seconds. 경과 시간(초).
   * @returns True while the border is still oscillating; false when settled. 진동 중이면 true, 정지하면 false.
   */
  step(dt: number): boolean {
    const safeDt = Math.min(dt, 0.033);
    const subSteps = 2;
    const h = safeDt / subSteps;
    const n = this.config.nodeCount;
    const { tension, restoring, damping, maxDisplacement } = this.config;
    const dampFactor = Math.exp(-damping * h);

    for (let s = 0; s < subSteps; s += 1) {
      for (let i = 1; i < n - 1; i += 1) {
        const waveForce =
          tension *
          (this.displacements[i - 1] +
            this.displacements[i + 1] -
            2 * this.displacements[i]);
        const springForce = -restoring * this.displacements[i];
        this.accelerations[i] = waveForce + springForce;
      }

      for (let i = 1; i < n - 1; i += 1) {
        this.velocities[i] = (this.velocities[i] + this.accelerations[i] * h) * dampFactor;
        this.displacements[i] = clamp(
          this.displacements[i] + this.velocities[i] * h,
          -maxDisplacement,
          maxDisplacement,
        );
      }
    }

    return this.getEnergy() > SLEEP_THRESHOLD;
  }

  /**
   * Computes the peak vibration amplitude in pixels for subtle visual feedback.
   * 은은한 시각적 피드백을 위해 픽셀 단위의 최대 진동 진폭을 계산함.
   *
   * @returns Peak displacement/velocity metric. 최대 변위·속도 지표.
   */
  getEnergy(): number {
    let peak = 0;
    const n = this.config.nodeCount;
    for (let i = 1; i < n - 1; i += 1) {
      const mag =
        Math.abs(this.displacements[i]) + Math.abs(this.velocities[i]) * 0.03;
      if (mag > peak) peak = mag;
    }
    return peak;
  }

  /**
   * Resets all displacements and velocities back to a straight resting line.
   * 모든 변위와 속도를 정지 상태의 직선으로 초기화함.
   */
  reset(): void {
    this.displacements.fill(0);
    this.velocities.fill(0);
    this.accelerations.fill(0);
  }

  /**
   * Builds a smooth quadratic Bezier SVG path string for the current border shape.
   * 현재 경계선 모양에 대한 부드러운 2차 베지어 SVG 경로 문자열을 생성함.
   *
   * @param centerX - Resting horizontal X coordinate inside the SVG viewport. SVG 뷰포트 내 정지 X 좌표.
   * @param height - Viewport height in pixels. 픽셀 단위 뷰포트 높이.
   * @returns SVG path `d` attribute string. SVG `d` 속성 문자열.
   */
  buildSvgPath(centerX: number, height: number): string {
    const n = this.config.nodeCount;
    const safeHeight = Math.max(height, 1);
    const stepY = safeHeight / (n - 1);

    let d = `M ${centerX.toFixed(2)} 0`;
    for (let i = 1; i < n - 1; i += 1) {
      const x1 = centerX + this.displacements[i];
      const y1 = i * stepY;
      const x2 = centerX + this.displacements[i + 1];
      const y2 = (i + 1) * stepY;
      const midX = (x1 + x2) * 0.5;
      const midY = (y1 + y2) * 0.5;
      d += ` Q ${x1.toFixed(2)} ${y1.toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`;
    }
    d += ` L ${centerX.toFixed(2)} ${safeHeight.toFixed(2)}`;
    return d;
  }
}
