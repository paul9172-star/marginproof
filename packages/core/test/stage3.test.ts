import { describe, expect, it } from 'vitest';
import {
  computeRoi,
  DEFAULT_RULE,
  evaluateGuardrail,
  GuardrailRuleInputSchema,
  INITIAL_STATE,
  paretoFrontier,
  runGuardrailSeries,
  sanitizeAcceptanceBatch,
} from '../src';

const H = 3_600_000;

describe('가드레일 엔진', () => {
  it('80% 경보 → 100% 강등 → 120% 하드캡 순서로 올라간다', () => {
    const r = runGuardrailSeries(
      DEFAULT_RULE,
      [79, 82, 101, 121].map((b, i) => ({ atMs: i * 48 * H, burnPct: b })),
    );
    expect(r.events.map((e) => e.kind)).toEqual(['alert', 'downgrade', 'hardcap']);
    expect(r.final.level).toBe('hardcap');
  });

  it('한 번에 건너뛰면 가장 높은 단계 이벤트 하나만', () => {
    const r = evaluateGuardrail(DEFAULT_RULE, 130, INITIAL_STATE, 0);
    expect(r.event).toBe('hardcap');
  });

  it('히스테리시스: 임계치 바로 아래(−5%p 이내)에서는 해제하지 않는다 — 깜박임 방지', () => {
    const r = runGuardrailSeries(
      DEFAULT_RULE,
      [81, 79, 81, 79, 76, 81].map((b, i) => ({ atMs: i * 48 * H, burnPct: b })),
    );
    // 81 경보 → 79·81·79는 유지 → 76(≤75? 아님) 유지 → … 깜박임 없이 경보 1회
    expect(r.events.map((e) => e.kind)).toEqual(['alert']);
    const r2 = runGuardrailSeries(
      DEFAULT_RULE,
      [81, 74].map((b, i) => ({ atMs: i * 48 * H, burnPct: b })),
    );
    expect(r2.events.map((e) => e.kind)).toEqual(['alert', 'recover']);
    expect(r2.final.level).toBe('normal');
  });

  it('쿨다운: 해제 후 24시간 안에 다시 넘으면 같은 종류 알림은 삼킨다', () => {
    const r = runGuardrailSeries(DEFAULT_RULE, [
      { atMs: 0, burnPct: 85 },
      { atMs: 2 * H, burnPct: 70 }, // recover
      { atMs: 4 * H, burnPct: 85 }, // alert again → 쿨다운으로 억제
      { atMs: 30 * H, burnPct: 70 },
      { atMs: 60 * H, burnPct: 85 }, // 24h 지남 → 다시 발동
    ]);
    expect(r.events.map((e) => e.kind)).toEqual(['alert', 'recover', 'alert']);
    expect(r.suppressed).toBeGreaterThanOrEqual(1);
  });

  it('하드캡 없음(null)이면 하드캡 단계가 없다', () => {
    expect(evaluateGuardrail({ ...DEFAULT_RULE, hardcapPct: null }, 200, INITIAL_STATE, 0).state.level).toBe(
      'downgrade',
    );
  });
});

describe('규칙 입력 검증', () => {
  const ok = {
    scope_type: 'service',
    scope_id: 'svc_resume',
    alert_pct: 80,
    downgrade_pct: 100,
    hardcap_pct: 120,
    downgrade_map: [{ from: 'a', to: 'b', traffic_pct: 100 }],
  };
  it('정상 입력 + 기본값', () => {
    const r = GuardrailRuleInputSchema.parse(ok);
    expect(r.hysteresis_pct).toBe(5);
    expect(r.cooldown_hours).toBe(24);
    expect(r.auto_downgrade).toBe(false);
  });
  it('경보 ≥ 강등이면 거부, 하드캡 ≤ 강등이면 거부', () => {
    expect(GuardrailRuleInputSchema.safeParse({ ...ok, alert_pct: 100 }).success).toBe(false);
    expect(GuardrailRuleInputSchema.safeParse({ ...ok, hardcap_pct: 90 }).success).toBe(false);
  });
});

describe('행동 기반 ROI', () => {
  it('수락률·good-as-is·재작업 강도·절감 시간', () => {
    const r = computeRoi({
      accept: 62,
      edit: 27,
      reject: 11,
      editRatioSum: 27 * 0.3,
      stdMinutes: 20,
      hourlyKrw: 30_000,
      aiCostKrw: 1_500,
    });
    expect(r.acceptancePct).toBe(89);
    expect(r.goodAsIsPct).toBe(62);
    expect(r.reworkIntensity).toBeCloseTo(0.3, 10);
    // (62 + 27×0.7) × 20분 = 80.9 × 20 / 60 = 26.9667시간
    expect(r.savedHours).toBeCloseTo(26.9667, 3);
    expect(r.valueKrw).toBe(809_000);
    expect(r.costPerAcceptedKrw).toBeCloseTo(1500 / 89, 6);
  });
  it('가정값(표준 시간·단가)이 없으면 금액 환산을 하지 않는다', () => {
    const r = computeRoi({
      accept: 1,
      edit: 0,
      reject: 0,
      editRatioSum: 0,
      stdMinutes: null,
      hourlyKrw: null,
      aiCostKrw: 10,
    });
    expect(r.valueKrw).toBeNull();
    expect(r.roiPct).toBeNull();
  });
});

describe('비용-품질 프론티어', () => {
  it('지배된 점(더 싸고 품질이 같거나 높은 후보가 있는 점)을 골라낸다', () => {
    const r = paretoFrontier([
      { id: 'sonnet', quality: 94, unitCost: 540 },
      { id: 'haiku', quality: 90, unitCost: 180 },
      { id: 'gpt-4.1', quality: 91, unitCost: 420 },
      { id: 'gemini-pro', quality: 92, unitCost: 330 },
    ]);
    expect(r.frontier.map((p) => p.id)).toEqual(['haiku', 'gemini-pro', 'sonnet']);
    expect(r.dominated).toEqual([{ id: 'gpt-4.1', quality: 91, unitCost: 420, dominatedBy: 'gemini-pro' }]);
  });
});

describe('수락 이벤트 Zero-Payload', () => {
  it('산출물 원문(content)은 버리고 action만 받는다', () => {
    const r = sanitizeAcceptanceBatch([
      { service: 'translate', action: 'edit', edit_ratio: 0.2, content: '번역된 계약서 원문' },
      { service: 'x', action: 'maybe' },
    ]);
    expect(r.accepted).toHaveLength(1);
    expect(JSON.stringify(r.accepted)).not.toContain('계약서');
    expect(r.dropped).toEqual(['content']);
    expect(r.rejected[0]?.index).toBe(1);
  });
});
