/**
 * 예측: 실측 프로파일(또는 수동 프로파일) + 감지된 효과 → base/head 건당 원가.
 * 원가 계산은 대시보드와 같은 @marginproof/core 함수만 쓴다(구현이 두 벌이면 숫자가 갈라진다).
 *
 * 가정(코멘트에 그대로 적는다)
 *  - 프롬프트 변화는 업무 1건의 모든 호출에 실린다(보수적)
 *  - 재시도는 retryRate만큼 같은 크기의 호출이 한 번 더 일어난다
 *  - 모델이 바뀌어도 토큰 수는 같다(토크나이저 차이 무시)
 */
import { callCostMicros, type ModelPrice, microsToKrwExact, PriceBook } from '@marginproof/core';
import type { BotConfig, Profile } from './config';
import type { Detection } from './detect';

export interface TraceShape {
  model: string;
  /** 일부 호출만 다른 모델을 쓰는 경우(예: 6단계 중 1단계만 교체) — 나머지는 model */
  altModel?: string;
  /** altModel을 쓰는 호출 비율(0~1) */
  altFraction?: number;
  inputTokens: number;
  outputTokens: number;
  callsPerTrace: number;
  retryRate: number;
  cachedShare: number;
}

export interface Prediction {
  base: TraceShape & { unitKrw: number };
  head: TraceShape & { unitKrw: number };
  deltaKrw: number;
  deltaPct: number | null;
  monthlyTraces: number;
  monthlyBaseKrw: number;
  monthlyHeadKrw: number;
  monthlyDeltaKrw: number;
  /** 0~1 */
  confidence: number;
  unpricedModels: string[];
  assumptions: string[];
}

const book = new PriceBook();

function priceOf(model: string): ModelPrice | undefined {
  return book.find(model);
}

/** 업무 1건 원가(원, 소수 포함) */
export function traceCostKrw(s: TraceShape, usdKrw: number): number | null {
  const p = priceOf(s.model);
  if (!p) return null;
  const input = Math.max(0, Math.round(s.inputTokens));
  const cached = Math.round(input * Math.min(1, Math.max(0, s.cachedShare)));
  const usage = {
    inputTokens: input - cached,
    cachedInputTokens: cached,
    outputTokens: Math.max(0, Math.round(s.outputTokens)),
  };
  let call = callCostMicros(usage, p);
  const f = Math.min(1, Math.max(0, s.altFraction ?? 0));
  if (s.altModel && f > 0) {
    const ap = priceOf(s.altModel);
    if (!ap) return null;
    call = call * (1 - f) + callCostMicros(usage, ap) * f;
  }
  const perTrace = call * Math.max(0, s.callsPerTrace) * (1 + Math.max(0, s.retryRate));
  return microsToKrwExact(perTrace, usdKrw);
}

/** 화면 표시용 모델 이름(일부 교체면 "a + b 17%") */
export function modelLabel(s: TraceShape): string {
  return s.altModel && (s.altFraction ?? 0) > 0 && (s.altFraction ?? 0) < 1
    ? `${s.model} + ${s.altModel} ${Math.round((s.altFraction ?? 0) * 100)}%`
    : s.altModel && (s.altFraction ?? 0) >= 1
      ? s.altModel
      : s.model;
}

export function applyEffects(base: TraceShape, detections: readonly Detection[], cfg: BotConfig): TraceShape {
  const h: TraceShape = { ...base };
  for (const d of detections) {
    const e = d.effect;
    if (e.modelTo) {
      // 교체된 호출 지점 수 ÷ 업무당 호출 수 = 새 모델을 쓰는 호출 비율(호출 1개짜리 서비스면 전부)
      const sites = Math.max(1, e.sites ?? 1);
      const f = base.callsPerTrace <= 1 ? 1 : Math.min(1, sites / base.callsPerTrace);
      if (f >= 1) h.model = e.modelTo;
      else {
        h.altModel = e.modelTo;
        h.altFraction = Math.min(1, (h.altFraction ?? 0) + f);
      }
    }
    if (e.inputTokensDelta) h.inputTokens += e.inputTokensDelta;
    if (e.callsDelta) h.callsPerTrace += e.callsDelta;
    if (e.outputMultiplier) h.outputTokens *= e.outputMultiplier;
    if (e.outputCap !== undefined && e.outputCap < h.outputTokens) h.outputTokens = e.outputCap;
    if (e.cache === 'on') h.cachedShare = Math.max(h.cachedShare, cfg.cacheableShare);
    if (e.cache === 'off') h.cachedShare = 0;
    if (e.maxRetriesTo !== undefined && e.maxRetriesFrom !== undefined) {
      // 기대 추가 호출 = p + p² + … + p^N
      const p = Math.min(0.9, base.retryRate);
      const extra = (n: number) => (p === 0 ? 0 : (p * (1 - p ** n)) / (1 - p));
      h.retryRate = Math.max(0, h.retryRate + extra(e.maxRetriesTo) - extra(e.maxRetriesFrom));
    }
  }
  h.inputTokens = Math.max(0, h.inputTokens);
  h.callsPerTrace = Math.max(0, h.callsPerTrace);
  return h;
}

export function predict(profile: Profile, detections: readonly Detection[], cfg: BotConfig): Prediction {
  const base: TraceShape = {
    model: profile.model,
    inputTokens: profile.avgInputTokens,
    outputTokens: profile.avgOutputTokens,
    callsPerTrace: profile.callsPerTrace,
    retryRate: profile.retryRate,
    cachedShare: profile.cachedShare,
  };
  // 모델 교체가 "다른 모델"에서 일어났다면(예: 보조 기능) 서비스 주력 모델 교체로 보지 않는다
  const relevantDetections = detections.filter(
    (d) =>
      !d.effect.modelFrom ||
      d.effect.modelFrom === profile.model ||
      sameFamily(d.effect.modelFrom, profile.model),
  );
  const head = applyEffects(base, relevantDetections, cfg);
  const unpriced = [base.model, head.model, head.altModel ?? base.model].filter((m) => !priceOf(m));
  const b = traceCostKrw(base, cfg.usdKrw) ?? 0;
  const hk = traceCostKrw(head, cfg.usdKrw) ?? 0;
  const monthly = profile.monthlyTraces;

  // 신뢰도: 감지 규칙 신뢰도의 원가 가중 평균 × 프로파일 신뢰도
  let conf = 1;
  if (relevantDetections.length > 0)
    conf = Math.min(
      ...relevantDetections.filter((d) => d.kind !== 'resend_history').map((d) => d.confidence),
      1,
    );
  if (profile.source === 'config') conf *= 0.8;
  if (profile.source === 'measured' && (profile.sampleTraces ?? 0) < 1000) conf *= 0.85;
  if (unpriced.length) conf *= 0.5;

  const assumptions = [
    '프롬프트를 실행하지 않은 정적 추정',
    '모델이 바뀌어도 토큰 수는 같다고 가정',
    'list price 기준(약정·볼륨 할인 미반영)',
  ];
  if (relevantDetections.some((d) => d.kind === 'prompt_size') && base.callsPerTrace > 1)
    assumptions.push('변경된 프롬프트가 업무 1건의 모든 호출에 실린다고 가정(보수적)');
  if ([base.model, head.model].some((m) => m.startsWith('claude')))
    assumptions.push('Anthropic 토큰은 cl100k × 1.10으로 근사');
  if (relevantDetections.some((d) => d.effect.cache === 'off') && base.cachedShare === 0)
    assumptions.push('실측 캐시 적중률이 0%라 캐시 제거의 원가 영향이 없음');
  if (head.altModel)
    assumptions.push(
      `모델 교체는 업무 ${base.callsPerTrace.toFixed(1)}콜 중 ${Math.round((head.altFraction ?? 0) * 100)}%에만 적용된다고 가정(교체된 호출 지점 수 기준)`,
    );

  return {
    base: { ...base, unitKrw: b },
    head: { ...head, unitKrw: hk },
    deltaKrw: hk - b,
    deltaPct: b === 0 ? null : ((hk - b) / b) * 100,
    monthlyTraces: monthly,
    monthlyBaseKrw: Math.round(b * monthly),
    monthlyHeadKrw: Math.round(hk * monthly),
    monthlyDeltaKrw: Math.round((hk - b) * monthly),
    confidence: Math.round(conf * 100) / 100,
    unpricedModels: [...new Set(unpriced)],
    assumptions,
  };
}

function sameFamily(a: string, b: string): boolean {
  return a.split('-').slice(0, 2).join('-') === b.split('-').slice(0, 2).join('-');
}
