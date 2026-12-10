/**
 * 게이트(§5.3). 기본은 warn-only — 첫 주에 CI를 빨갛게 만들면 팀이 봇을 끈다.
 *   warn : Δ% ≥ +20% 또는 월 영향 ≥ ₩100,000
 *   block: Δ% ≥ +50% 또는 건당 Δ ≥ ₩100 또는 trace당 호출 수 +3 이상  (gate: block일 때만 실제 차단)
 *   통과 : cost-override 라벨 또는 커밋 메시지 [cost-ok]
 *   신뢰도 < 70% 이면 항상 warn-only
 */
import type { BotConfig } from './config';
import type { Prediction } from './predict';

export type GateResult = 'pass' | 'warn' | 'block' | 'override';

export interface GateDecision {
  result: GateResult;
  /** block 조건에 걸렸지만 warn 모드·낮은 신뢰도라 경고로 낮춘 경우 */
  wouldBlock: boolean;
  reasons: string[];
  /** GitHub check run conclusion */
  conclusion: 'success' | 'neutral' | 'failure';
}

export function decideGate(
  p: Prediction,
  cfg: BotConfig,
  ctx: { labels?: string[]; commitMessages?: string[] } = {},
): GateDecision {
  const t = cfg.thresholds;
  const reasons: string[] = [];
  const pct = p.deltaPct ?? 0;
  const callsDelta = p.head.callsPerTrace - p.base.callsPerTrace;

  const blockReasons: string[] = [];
  if (pct >= t.blockPct) blockReasons.push(`건당 원가 +${pct.toFixed(1)}% ≥ +${t.blockPct}%`);
  if (p.deltaKrw >= t.absKrw) blockReasons.push(`건당 +₩${Math.round(p.deltaKrw)} ≥ ₩${t.absKrw}`);
  if (callsDelta >= t.calls) blockReasons.push(`업무당 호출 +${callsDelta} ≥ +${t.calls}`);
  const warnReasons: string[] = [];
  if (pct >= t.pct && pct < t.blockPct) warnReasons.push(`건당 원가 +${pct.toFixed(1)}% ≥ +${t.pct}%`);
  if (p.monthlyDeltaKrw >= t.monthlyKrw)
    warnReasons.push(
      `월 영향 +₩${p.monthlyDeltaKrw.toLocaleString('ko-KR')} ≥ ₩${t.monthlyKrw.toLocaleString('ko-KR')}`,
    );
  const blockHit = blockReasons.length > 0;
  const warnHit = blockHit || warnReasons.length > 0;
  reasons.push(...blockReasons, ...warnReasons);

  const overridden =
    (ctx.labels ?? []).includes(cfg.overrideLabel) ||
    (ctx.commitMessages ?? []).some((m) => m.includes('[cost-ok]'));
  if (warnHit && overridden)
    return {
      result: 'override',
      wouldBlock: blockHit,
      reasons: [...reasons, `${cfg.overrideLabel} 라벨 또는 [cost-ok]로 통과`],
      conclusion: 'success',
    };
  if (blockHit) {
    const lowConf = p.confidence < 0.7;
    if (cfg.gate === 'block' && !lowConf)
      return { result: 'block', wouldBlock: true, reasons, conclusion: 'failure' };
    if (lowConf) reasons.push(`신뢰도 ${Math.round(p.confidence * 100)}% < 70% — 경고만`);
    return { result: 'warn', wouldBlock: true, reasons, conclusion: 'neutral' };
  }
  if (warnHit) return { result: 'warn', wouldBlock: false, reasons, conclusion: 'neutral' };
  return { result: 'pass', wouldBlock: false, reasons: [], conclusion: 'success' };
}
