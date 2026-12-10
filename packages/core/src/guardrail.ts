/**
 * 가드레일 규칙 엔진(§4.9.7).
 *   발동 순서: hardcap(≥hardcap) > downgrade(≥downgrade) > alert(≥alert)
 *   히스테리시스: 해제는 각 임계치 −hysteresis%p 이하에서만(경계에서 깜박이지 않게)
 *   쿨다운: 같은 스코프·같은 종류는 cooldownHours에 1회만 발동(알림 폭탄 방지)
 * 순수 함수 — 시드(발동 이력 재구성)·규칙 편집기 미리보기·크론이 같은 함수를 쓴다.
 */
export type GuardLevel = 'normal' | 'alert' | 'downgrade' | 'hardcap';
export type GuardEventKind = 'alert' | 'downgrade' | 'hardcap' | 'recover';

export interface GuardrailRule {
  alertPct: number;
  downgradePct: number;
  hardcapPct: number | null;
  hysteresisPct: number;
  cooldownHours: number;
}

export const DEFAULT_RULE: GuardrailRule = {
  alertPct: 80,
  downgradePct: 100,
  hardcapPct: 120,
  hysteresisPct: 5,
  cooldownHours: 24,
};

export interface GuardState {
  level: GuardLevel;
  /** 종류별 마지막 발동 시각(ms) */
  lastFired: Partial<Record<GuardEventKind, number>>;
}

export const INITIAL_STATE: GuardState = { level: 'normal', lastFired: {} };

const RANK: Record<GuardLevel, number> = { normal: 0, alert: 1, downgrade: 2, hardcap: 3 };

function thresholdOf(rule: GuardrailRule, level: GuardLevel): number {
  if (level === 'hardcap') return rule.hardcapPct ?? Number.POSITIVE_INFINITY;
  if (level === 'downgrade') return rule.downgradePct;
  if (level === 'alert') return rule.alertPct;
  return Number.NEGATIVE_INFINITY;
}

/** 소진율만 보고 올라갈 수 있는 최고 단계 */
export function rawLevel(burnPct: number | null, rule: GuardrailRule): GuardLevel {
  if (burnPct === null) return 'normal';
  if (rule.hardcapPct !== null && burnPct >= rule.hardcapPct) return 'hardcap';
  if (burnPct >= rule.downgradePct) return 'downgrade';
  if (burnPct >= rule.alertPct) return 'alert';
  return 'normal';
}

export interface GuardStep {
  state: GuardState;
  /** 이번 평가에서 발생한 이벤트(없으면 null) */
  event: GuardEventKind | null;
  /** 쿨다운 때문에 삼킨 이벤트 */
  suppressed: GuardEventKind | null;
}

export function evaluateGuardrail(
  rule: GuardrailRule,
  burnPct: number | null,
  prev: GuardState,
  nowMs: number,
): GuardStep {
  const target = rawLevel(burnPct, rule);
  let level = prev.level;
  let event: GuardEventKind | null = null;

  if (RANK[target] > RANK[prev.level]) {
    level = target;
    event = target as GuardEventKind;
  } else if (RANK[target] < RANK[prev.level]) {
    // 히스테리시스: 현재 단계 임계치 − h 이하로 내려와야 한 단계씩 해제
    let l = prev.level;
    while (l !== 'normal' && burnPct !== null && burnPct <= thresholdOf(rule, l) - rule.hysteresisPct) {
      l = l === 'hardcap' ? 'downgrade' : l === 'downgrade' ? 'alert' : 'normal';
    }
    if (RANK[l] < RANK[prev.level]) {
      level = l;
      event = 'recover';
    }
  }

  const lastFired = { ...prev.lastFired };
  let suppressed: GuardEventKind | null = null;
  if (event) {
    const last = lastFired[event];
    if (last !== undefined && nowMs - last < rule.cooldownHours * 3_600_000) {
      // 쿨다운 중이면 이벤트도, 단계 변화도 반영하지 않는다(다음 평가에서 다시 판단)
      suppressed = event;
      event = null;
      level = prev.level;
    } else lastFired[event] = nowMs;
  }
  return { state: { level, lastFired }, event, suppressed };
}

export interface SeriesEvent {
  index: number;
  kind: GuardEventKind;
  burnPct: number;
  level: GuardLevel;
}

/** 시점별 소진율 시리즈에 규칙을 순서대로 적용(발동 이력 재구성·미리보기) */
export function runGuardrailSeries(
  rule: GuardrailRule,
  series: readonly { atMs: number; burnPct: number | null }[],
  start: GuardState = INITIAL_STATE,
): { events: SeriesEvent[]; suppressed: number; final: GuardState } {
  let st = start;
  const events: SeriesEvent[] = [];
  let suppressed = 0;
  series.forEach((p, index) => {
    const r = evaluateGuardrail(rule, p.burnPct, st, p.atMs);
    st = r.state;
    if (r.event) events.push({ index, kind: r.event, burnPct: p.burnPct ?? 0, level: st.level });
    if (r.suppressed) suppressed++;
  });
  return { events, suppressed, final: st };
}
