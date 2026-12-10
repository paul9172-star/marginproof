/** 백분위 — nearest-rank 방식(표본이 작을 때 보간보다 정직하다). values는 정렬 불필요 */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  if (p <= 0 || p > 100) throw new RangeError('p는 (0, 100] 범위');
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(0, rank - 1)] ?? null;
}

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

export function stddev(values: readonly number[]): number {
  const m = mean(values);
  if (m === null || values.length < 2) return 0;
  let s = 0;
  for (const v of values) s += (v - m) ** 2;
  return Math.sqrt(s / (values.length - 1));
}

/** 등폭 히스토그램 */
export function histogram(
  values: readonly number[],
  edges: readonly number[],
): { from: number; to: number; count: number }[] {
  const bins = edges.slice(0, -1).map((from, i) => ({ from, to: edges[i + 1] as number, count: 0 }));
  for (const v of values) {
    const idx = bins.findIndex((b, i) => v >= b.from && (v < b.to || (i === bins.length - 1 && v <= b.to)));
    if (idx >= 0) (bins[idx] as { count: number }).count++;
  }
  return bins;
}
