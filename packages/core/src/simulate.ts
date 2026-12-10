/**
 * 모델 교체·시맨틱 캐싱 시뮬레이션(§3.5, §4.9.8).
 *
 * 가정(화면에 항상 배지로 노출):
 *  1) "같은 trace를 다른 모델로 돌려도 토큰 수는 같다" — 토크나이저·추론 토큰 차이로 ±15% 오차 가능
 *  2) 캐시 히트 = trace 전체를 저장된 답으로 대체(임베딩 비용만 발생)
 *  3) 재시도율 변화는 반영하지 않음(보수적)
 *  4) 품질은 Shadow Eval 점수를 전환 비율로 선형 보간한 추정치
 */
import { microsToKrw } from './money';

export interface SimProfile {
  /** 기준(현재) 월말 예상 원가 — 마이크로 USD */
  beforeMonthlyMicros: number;
  /** 월 예상 업무 수 */
  monthlyTraces: number;
  /** 실측 토큰을 후보 모델 단가로 다시 계산했을 때 원가 비율(후보/기준). 예: Haiku/Sonnet = 1/3 */
  targetPriceRatio: number;
  /** 캐시 조회 1회(임베딩) 원가 — 마이크로 USD */
  embeddingMicrosPerTrace: number;
  /** Shadow Eval 품질(0~100). 없으면 null → "품질 미측정" */
  qualityBaseline: number | null;
  qualityCandidate: number | null;
  usdKrw: number;
}

export interface SimOptions {
  /** 경량 모델 전환 비율 0~1 */
  switchPct: number;
  /** 캐시 히트율 0~1 (캐싱 OFF면 0) */
  cacheHitRate: number;
}

export interface SimResult {
  beforeKrw: number;
  afterKrw: number;
  savingKrw: number;
  deltaPct: number;
  beforeUnitKrw: number;
  afterUnitKrw: number;
  qualityBefore: number | null;
  qualityAfter: number | null;
  qualityDelta: number | null;
  /** 승격 판정: 품질 하락 ≤3점 & 절감 ≥30% */
  verdict: 'promote' | 'caution' | 'reject' | 'unmeasured' | 'no_change';
}

export function simulate(base: SimProfile, opt: SimOptions): SimResult {
  const t = clamp01(opt.switchPct);
  const h = clamp01(opt.cacheHitRate);
  const before = base.beforeMonthlyMicros;
  const blended = before * (1 - t) + before * base.targetPriceRatio * t;
  const afterMicros = Math.round(blended * (1 - h) + h * base.monthlyTraces * base.embeddingMicrosPerTrace);

  const beforeKrw = microsToKrw(before, base.usdKrw);
  const afterKrw = microsToKrw(afterMicros, base.usdKrw);
  const traces = Math.max(base.monthlyTraces, 1);

  const qb = base.qualityBaseline;
  const qc = base.qualityCandidate;
  const qualityAfter = qb === null || qc === null ? null : qb - t * (qb - qc);
  const qualityDelta = qb === null || qualityAfter === null ? null : qualityAfter - qb;
  const savingPct = beforeKrw === 0 ? 0 : ((beforeKrw - afterKrw) / beforeKrw) * 100;

  let verdict: SimResult['verdict'];
  if (t === 0 && h === 0) verdict = 'no_change';
  else if (t > 0 && qualityDelta === null) verdict = 'unmeasured';
  else if (qualityDelta !== null && qualityDelta < -3) verdict = 'reject';
  else if (savingPct >= 30 && (qualityDelta === null || qualityDelta >= -2)) verdict = 'promote';
  else if (savingPct >= 30) verdict = 'caution';
  else verdict = 'caution';

  return {
    beforeKrw,
    afterKrw,
    savingKrw: beforeKrw - afterKrw,
    deltaPct: beforeKrw === 0 ? 0 : (afterKrw / beforeKrw - 1) * 100,
    beforeUnitKrw: microsToKrwFloat(before / traces, base.usdKrw),
    afterUnitKrw: microsToKrwFloat(afterMicros / traces, base.usdKrw),
    qualityBefore: qb,
    qualityAfter,
    qualityDelta,
    verdict,
  };
}

function microsToKrwFloat(micros: number, usdKrw: number): number {
  return (micros * usdKrw) / 1_000_000;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));
}
