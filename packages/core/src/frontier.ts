/**
 * 비용-품질 프론티어(§3.5.4).
 * X = 품질(높을수록 좋음), Y = 건당 원가(낮을수록 좋음).
 * 프론티어 = 어떤 다른 후보에도 지배되지 않는 점(더 싸면서 품질이 같거나 높은 후보가 없는 점).
 * 지배된 점 = "같은 품질을 더 싸게 낼 수 있는데 비싸게 쓰는" 모델 → 교체 후보.
 */
export interface FrontierPoint {
  id: string;
  quality: number;
  unitCost: number;
}

export interface FrontierResult<T extends FrontierPoint> {
  frontier: T[];
  dominated: (T & { dominatedBy: string })[];
}

export function paretoFrontier<T extends FrontierPoint>(points: readonly T[]): FrontierResult<T> {
  const frontier: T[] = [];
  const dominated: (T & { dominatedBy: string })[] = [];
  for (const p of points) {
    const by = points.find(
      (q) =>
        q.id !== p.id &&
        q.quality >= p.quality &&
        q.unitCost <= p.unitCost &&
        (q.quality > p.quality || q.unitCost < p.unitCost),
    );
    if (by) dominated.push({ ...p, dominatedBy: by.id });
    else frontier.push(p);
  }
  frontier.sort((a, b) => a.quality - b.quality);
  return { frontier, dominated };
}
