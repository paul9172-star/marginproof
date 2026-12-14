/**
 * 단가표와 호출 원가 계산.
 * 단가는 "USD / 1M tokens"를 1,000,000배 한 정수(micro-USD per Mtok)로 보관한다.
 *   예) $2.50/M → 2,500,000, $0.0375/M → 37,500 (milli 단위였다면 38로 반올림돼 정밀도를 잃는다)
 * 그러면 `토큰 × micro` 가 정수로 정확히 떨어지고, ÷1,000,000 한 번만 반올림하면 마이크로 USD가 된다.
 *   (USD/M × 토큰 = 마이크로 USD 이므로)
 */
import { divRoundHalfUp } from './money';

export type Provider = 'openai' | 'anthropic' | 'google' | 'azure' | 'bedrock' | 'other';

export interface ModelPrice {
  provider: Provider;
  model: string;
  /** 단가 적용 시작일(YYYY-MM-DD) */
  effectiveFrom: string;
  inputMicro: number;
  outputMicro: number;
  /** 캐시 읽기 단가. 없으면 입력 단가 */
  cachedInputMicro?: number;
  /** 캐시 쓰기 단가. 없으면 입력 단가 */
  cacheWriteMicro?: number;
  /** 화면 표시명 */
  label: string;
  sourceNote: string;
}

export interface Usage {
  /** 비캐시 입력 토큰(SDK가 정규화한 값 — 캐시 읽기/쓰기 토큰 제외) */
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
}

/** USD/M 실수 → micro 정수 ($0.000001/M 단위까지 보존) */
export function toMicro(usdPerMtok: number): number {
  return Math.round(usdPerMtok * 1_000_000);
}

/**
 * 호출 1회의 원가(마이크로 USD, 정수, half-up).
 * 주의: inputTokens는 "비캐시 입력"이다. 캐시 읽기·쓰기 토큰을 inputTokens에 포함해 보내는
 * 제공자가 있으므로 SDK/어댑터에서 정규화한다(이중 계산 방지).
 */
export function callCostMicros(u: Usage, p: ModelPrice): number {
  const cached = u.cachedInputTokens ?? 0;
  const write = u.cacheWriteTokens ?? 0;
  for (const v of [u.inputTokens, u.outputTokens, cached, write]) {
    if (!Number.isInteger(v) || v < 0) throw new RangeError(`토큰 수는 0 이상 정수여야 합니다: ${v}`);
  }
  const microTotal =
    u.inputTokens * p.inputMicro +
    cached * (p.cachedInputMicro ?? p.inputMicro) +
    write * (p.cacheWriteMicro ?? p.inputMicro) +
    u.outputTokens * p.outputMicro;
  return divRoundHalfUp(microTotal, 1_000_000);
}

const NOTE = '2026-12 공개 정가(list price) 시드 — 구현·운영 시점 재확인 필요';

/** §4.10 단가 시드. 코드가 아니라 데이터로 취급한다(DB model_pricing 시드의 원본). */
export const PRICE_SEED: ModelPrice[] = [
  p('openai', 'gpt-4o', 'GPT-4o', 2.5, 10, 1.25),
  p('openai', 'gpt-4o-mini', 'GPT-4o-mini', 0.15, 0.6, 0.075),
  p('openai', 'gpt-4.1', 'GPT-4.1', 2, 8, 0.5),
  p('openai', 'gpt-4.1-mini', 'GPT-4.1-mini', 0.4, 1.6, 0.1),
  p('anthropic', 'claude-opus-4-1', 'Claude Opus 4.1', 15, 75, 1.5, 18.75),
  p('anthropic', 'claude-sonnet-4-5', 'Claude Sonnet 4.5', 3, 15, 0.3, 3.75),
  p('anthropic', 'claude-haiku-4-5', 'Claude Haiku 4.5', 1, 5, 0.1, 1.25),
  p('google', 'gemini-2.5-pro', 'Gemini 2.5 Pro', 1.25, 10),
  p('google', 'gemini-2.5-flash', 'Gemini 2.5 Flash', 0.3, 2.5),
  p('openai', 'text-embedding-3-small', 'text-embedding-3-small', 0.02, 0),
];

function p(
  provider: Provider,
  model: string,
  label: string,
  input: number,
  output: number,
  cachedInput?: number,
  cacheWrite?: number,
): ModelPrice {
  return {
    provider,
    model,
    label,
    effectiveFrom: '2025-01-01', // 시드 적용 시작일(단가 확인일은 sourceNote)
    inputMicro: toMicro(input),
    outputMicro: toMicro(output),
    cachedInputMicro: cachedInput === undefined ? undefined : toMicro(cachedInput),
    cacheWriteMicro: cacheWrite === undefined ? undefined : toMicro(cacheWrite),
    sourceNote: NOTE,
  };
}

/** 모델명 별칭(CSV·SDK에서 들어오는 표기 흔들림 흡수) */
const MODEL_ALIASES: Record<string, string> = {
  gpt4o: 'gpt-4o',
  'gpt-4o-2024-08-06': 'gpt-4o',
  'gpt-4o-2024-11-20': 'gpt-4o',
  'gpt-4o-mini-2024-07-18': 'gpt-4o-mini',
  'claude-sonnet-4.5': 'claude-sonnet-4-5',
  'claude-4.5-sonnet': 'claude-sonnet-4-5',
  'claude-sonnet-4-5-20250929': 'claude-sonnet-4-5',
  'claude-haiku-4.5': 'claude-haiku-4-5',
  'claude-haiku-4-5-20251001': 'claude-haiku-4-5',
  'claude-opus-4.1': 'claude-opus-4-1',
};

export function normalizeModel(raw: string): string {
  const m = raw.trim().toLowerCase().replace(/\s+/g, '-');
  return MODEL_ALIASES[m] ?? m;
}

export class PriceBook {
  private readonly byModel = new Map<string, ModelPrice[]>();

  constructor(prices: ModelPrice[] = PRICE_SEED) {
    for (const pr of prices) {
      const list = this.byModel.get(pr.model) ?? [];
      list.push(pr);
      list.sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
      this.byModel.set(pr.model, list);
    }
  }

  /** 날짜 기준 유효 단가. 없으면 undefined(= unpriced, 0원 처리 금지) */
  find(model: string, onDate = '9999-12-31'): ModelPrice | undefined {
    const list = this.byModel.get(normalizeModel(model));
    return list?.find((x) => x.effectiveFrom <= onDate);
  }

  label(model: string): string {
    return this.find(model)?.label ?? model;
  }

  all(): ModelPrice[] {
    return [...this.byModel.values()].flat();
  }
}
