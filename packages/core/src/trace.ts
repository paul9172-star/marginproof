/**
 * 업무(trace) 단위 합산과 분포.
 * 업무 1건 = trace 1개 = 사용자가 의도한 일 1건(문의 1건, 첨삭 1편).
 */
import { mean, percentile } from './stats';

export type CallStatus = 'ok' | 'error' | 'timeout' | 'aborted';

export interface CallRecord {
  traceUid: string;
  /** 단계 이름(span_name). 없으면 'call' */
  step?: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  costMicros: number;
  status: CallStatus;
  isRetry: boolean;
  streamAborted: boolean;
}

export interface TraceRecord {
  traceUid: string;
  status: CallStatus;
  /** 품질 기준 통과 여부(quality_rule 적용 결과) */
  success: boolean;
  synthetic?: boolean;
}

export interface TraceCost {
  traceUid: string;
  callCount: number;
  cost: number;
  normalCost: number;
  failedCost: number;
  retryCost: number;
  abortedCost: number;
}

export type LeakLine = 'normal' | 'failed' | 'retry' | 'aborted';

/**
 * 누수 라인 분류(배타적, 우선순위 순):
 *  - 재시도: is_retry=true (재시도이면서 중단된 호출도 재시도로 분류 — 중복 제거)
 *  - 스트리밍 중단: stream_aborted=true
 *  - 실패 호출: status가 error/timeout (결과 없이 청구된 돈)
 *  - 정상: 나머지
 * 불변식: normal + failed + retry + aborted === total (테스트로 강제)
 * 문서 §3.3.3의 3라인(정상/재시도/중단)에 '실패 호출'을 분리했다 — 재시도의 원인이 된
 * 첫 실패 시도의 비용이 정상 라인에 섞이지 않게 하기 위해서다.
 */
export function classifyCall(
  c: Pick<CallRecord, 'isRetry' | 'streamAborted'> & { status?: CallStatus },
): LeakLine {
  if (c.isRetry) return 'retry';
  if (c.streamAborted) return 'aborted';
  if (c.status === 'error' || c.status === 'timeout') return 'failed';
  return 'normal';
}

export function aggregateTraces(calls: readonly CallRecord[]): Map<string, TraceCost> {
  const out = new Map<string, TraceCost>();
  for (const c of calls) {
    let t = out.get(c.traceUid);
    if (!t) {
      t = {
        traceUid: c.traceUid,
        callCount: 0,
        cost: 0,
        normalCost: 0,
        failedCost: 0,
        retryCost: 0,
        abortedCost: 0,
      };
      out.set(c.traceUid, t);
    }
    t.callCount++;
    t.cost += c.costMicros;
    const k = classifyCall(c);
    if (k === 'retry') t.retryCost += c.costMicros;
    else if (k === 'aborted') t.abortedCost += c.costMicros;
    else if (k === 'failed') t.failedCost += c.costMicros;
    else t.normalCost += c.costMicros;
  }
  return out;
}

export interface LeakBreakdown {
  total: number;
  normal: number;
  failed: number;
  retry: number;
  aborted: number;
}

export function leakBreakdown(
  calls: readonly Pick<CallRecord, 'costMicros' | 'isRetry' | 'streamAborted' | 'status'>[],
): LeakBreakdown {
  const r: LeakBreakdown = { total: 0, normal: 0, failed: 0, retry: 0, aborted: 0 };
  for (const c of calls) {
    r.total += c.costMicros;
    r[classifyCall(c)] += c.costMicros;
  }
  return r;
}

export interface UnitCostSummary {
  /** 업무(trace) 수 */
  traces: number;
  successTraces: number;
  totalMicros: number;
  avgMicros: number | null;
  p50Micros: number | null;
  /** 표본 100건 미만이면 null(참고용으로도 숨김) */
  p95Micros: number | null;
  perSuccessMicros: number | null;
  /** 30건 미만 */
  smallSample: boolean;
  /** 100건 미만이면 p95는 참고용 */
  p95Reference: boolean;
}

/**
 * 업무 1건 원가 = Σtrace 원가 / trace 수
 * 성공 1건당 원가 = Σtrace 원가 / 품질 기준 통과 trace 수 (FinOps: cost per successful outcome)
 */
export function unitCostSummary(traceCosts: readonly number[], successTraces: number): UnitCostSummary {
  const n = traceCosts.length;
  let total = 0;
  for (const c of traceCosts) total += c;
  return {
    traces: n,
    successTraces,
    totalMicros: total,
    avgMicros: n === 0 ? null : total / n,
    p50Micros: percentile(traceCosts, 50),
    p95Micros: n < 30 ? null : percentile(traceCosts, 95),
    perSuccessMicros: successTraces === 0 ? null : total / successTraces,
    smallSample: n < 30,
    p95Reference: n < 100,
  };
}

export interface StepBreakdownRow {
  step: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  share: number;
  /** 단계별 trace당 원가 p95 */
  p95PerTraceMicros: number | null;
}

/** 단계(step)별 원가 비중 — "여기부터 줄이세요"의 근거 */
export function stepBreakdown(
  calls: readonly CallRecord[],
  stepOrder?: readonly string[],
): StepBreakdownRow[] {
  const by = new Map<
    string,
    { calls: number; in: number; out: number; cost: number; perTrace: Map<string, number> }
  >();
  let total = 0;
  for (const c of calls) {
    const key = c.step ?? 'call';
    let s = by.get(key);
    if (!s) {
      s = { calls: 0, in: 0, out: 0, cost: 0, perTrace: new Map() };
      by.set(key, s);
    }
    s.calls++;
    s.in += c.inputTokens;
    s.out += c.outputTokens;
    s.cost += c.costMicros;
    s.perTrace.set(c.traceUid, (s.perTrace.get(c.traceUid) ?? 0) + c.costMicros);
    total += c.costMicros;
  }
  const rows = [...by.entries()].map(([step, s]) => ({
    step,
    calls: s.calls,
    inputTokens: s.in,
    outputTokens: s.out,
    costMicros: s.cost,
    share: total === 0 ? 0 : s.cost / total,
    p95PerTraceMicros: s.perTrace.size < 30 ? null : percentile([...s.perTrace.values()], 95),
  }));
  if (stepOrder) {
    rows.sort((a, b) => idx(stepOrder, a.step) - idx(stepOrder, b.step));
  } else {
    rows.sort((a, b) => b.costMicros - a.costMicros);
  }
  return rows;
}

function idx(order: readonly string[], s: string): number {
  const i = order.indexOf(s);
  return i < 0 ? 999 : i;
}

export { mean };
