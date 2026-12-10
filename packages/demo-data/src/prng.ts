/** 결정론적 난수(mulberry32). 같은 seed → 같은 수열 → 같은 데모 숫자 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Rng = () => number;

/** 감마 분포(형상 k는 정수) — 지수분포 k개 합 */
export function gammaInt(rng: Rng, k: number, theta: number): number {
  let s = 0;
  for (let i = 0; i < k; i++) s += -Math.log(1 - rng());
  return s * theta;
}

/**
 * 최대 잉여(largest remainder) 배분: 정수 total을 가중치 비율대로 나눠 합이 정확히 total이 되게 한다.
 * 동점은 rng로 깬다(결정론 유지).
 */
export function allocate(total: number, weights: readonly number[], rng: Rng): number[] {
  const W = weights.reduce((a, b) => a + b, 0);
  if (W <= 0 || total <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / W);
  const base = raw.map(Math.floor);
  let rest = total - base.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) + rng() * 1e-6 }))
    .sort((a, b) => b.frac - a.frac);
  for (let j = 0; rest > 0; j = (j + 1) % order.length, rest--) {
    base[(order[j] as { i: number }).i]!++;
  }
  return base;
}

export function pick<T>(rng: Rng, xs: readonly T[]): T {
  return xs[Math.floor(rng() * xs.length)] as T;
}
