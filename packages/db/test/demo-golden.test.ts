/**
 * 숫자 회귀 테스트 — 데모 시드(seed=42)가 만드는 숫자가 docs/spec/07-demo-data.md와 1원도 다르지 않아야 한다.
 * 같은 테스트를 SQLite와 PostgreSQL에서 모두 돌린다(TEST_DATABASE_URL이 있을 때 PG 실행).
 *   TEST_DATABASE_URL=postgres://postgres:<비밀번호>@localhost:5432/marginproof pnpm --filter @marginproof/db test
 * 숫자가 바뀌면 이 테스트와 문서를 함께 고치고, PR에 이유를 쓴다.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roundUnitCostKrw } from '@marginproof/core';
import { generateDemo } from '@marginproof/demo-data';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, openForWrite } from '../src/client';
import { ingestEvents } from '../src/ingest';
import { getOverview, getServiceDetail, getSimulatorBase, getUserMargins } from '../src/queries';
import { resetDatabase } from '../src/seed';
import {
  getFrontier,
  getGuardrailEvents,
  getGuardrailRules,
  getPrChecks,
  getRoi,
  getTraceProfile,
  insertAcceptance,
  previewGuardrail,
  saveGuardrailRule,
} from '../src/stage23';
import { GOLDEN } from './golden';

const PG_URL = process.env.TEST_DATABASE_URL ?? null;
const targets: [string, string | null][] = [
  ['SQLite', null],
  ...(PG_URL ? ([['PostgreSQL', PG_URL]] as [string, string][]) : []),
];

describe('결정론', () => {
  it('같은 seed → 같은 데이터', () => {
    const a = generateDemo(42);
    const b = generateDemo(42);
    expect(a.traces.length).toBe(b.traces.length);
    expect(a.calls.reduce((s, c) => s + c.costMicros, 0)).toBe(b.calls.reduce((s, c) => s + c.costMicros, 0));
  });
});

describe.each(targets)('%s', (_name, url) => {
  let db: DB;

  beforeAll(async () => {
    const p = join(mkdtempSync(join(tmpdir(), 'mp-')), 'test.db');
    await resetDatabase(p, url);
    db = await openForWrite(p, url);
  }, 180_000);

  afterAll(async () => {
    await db?.close();
  });

  describe('집계 일관성', () => {
    it('rollup_daily 합 = llm_calls 합 = traces 합 = user_usage_daily 합 (마이크로 USD)', async () => {
      const sum = async (table: string) =>
        Number(((await db.get(`SELECT SUM(cost_usd_micros) AS s FROM ${table}`)) as { s: number }).s);
      const c = await sum('llm_calls');
      expect(await sum('rollup_daily')).toBe(c);
      expect(await sum('traces')).toBe(c);
      expect(await sum('user_usage_daily')).toBe(c); // 데모는 모든 업무에 user_ref가 있다
    });
  });

  describe('골든: 전사 종합 KPI', () => {
    it('KPI 4개와 예산', async () => {
      const o = await getOverview(db);
      expect(o.kpi.costMicros).toBe(GOLDEN.costMicros);
      expect(o.kpi.costKrw).toBe(GOLDEN.costKrw);
      expect(o.kpi.forecastKrw).toBe(GOLDEN.forecastKrw);
      expect(o.kpi.forecastBandKrw).toEqual(GOLDEN.forecastBandKrw);
      expect(o.kpi.forecastTrend).toBeNull();
      expect(o.kpi.budgetKrw).toBe(17_860_000);
      expect(o.kpi.projectedBurnPct!.toFixed(1)).toBe(GOLDEN.burnPct);
      expect(o.kpi.aiMarginPct!.toFixed(1)).toBe(GOLDEN.aiMarginPct);
      expect(o.kpi.deficitUsers).toBe(18);
      expect(o.kpi.pendingUsers).toBe(GOLDEN.pendingUsers);
      expect(o.daily).toHaveLength(31);
      const future = o.daily
        .filter((d) => d.forecastKrw !== null)
        .reduce((a, d) => a + (d.forecastKrw ?? 0), 0);
      expect(Math.abs(o.kpi.costKrw + future - o.kpi.forecastKrw!)).toBeLessThanOrEqual(21);
    });

    it('서비스 표', async () => {
      const o = await getOverview(db);
      expect(o.services.map((s) => s.slug)).toEqual(['chatbot', 'resume', 'translate']);
      for (const g of GOLDEN.services) {
        const s = o.services.find((x) => x.slug === g.slug)!;
        expect(s.traces).toBe(g.traces);
        expect(roundUnitCostKrw(s.unitCostKrw!)).toBe(g.unitKrw);
        expect(s.monthCostKrw).toBe(g.monthCostKrw);
        expect(s.forecastKrw).toBe(g.forecastKrw);
        expect(s.burnPct!.toFixed(1)).toBe(g.burnPct);
        expect(s.marginPct === null ? null : s.marginPct.toFixed(1)).toBe(g.marginPct);
      }
      const tr = o.services.find((x) => x.slug === 'translate')!;
      expect(tr.acceptancePct!.toFixed(1)).toBe('89.0');
      expect(tr.goodAsIsPct!.toFixed(1)).toBe('62.0');
      const sum = o.services.reduce((a, s) => a + s.monthCostKrw, 0);
      expect(Math.abs(sum - o.kpi.costKrw)).toBeLessThanOrEqual(2);
    });
  });

  describe('골든: 적자 유저', () => {
    it('자소서 Pro 176명 — 적자 18 · 판정 보류 9(신규)', async () => {
      const u = await getUserMargins(db, { service: 'resume' });
      expect(u.summary.users).toBe(176);
      expect(u.summary.deficit).toBe(18);
      expect(u.summary.pendingNew).toBe(9);
      expect(u.summary.recoverable).toBe(GOLDEN.recoverable);
      expect(u.summary.deficitLossKrw).toBe(GOLDEN.deficitLossKrw);
      expect(u.summary.watch).toBe(GOLDEN.watch);
      expect(u.summary.freeUsers).toBe(1_300);
      const top = u.rows[0]!;
      expect(top.state).toBe('deficit');
      expect(top.mtdTraces).toBe(70);
      expect(top.marginKrw).toBe(GOLDEN.topUserMarginKrw);
      expect((await getUserMargins(db, { service: 'chatbot' })).summary.deficit).toBe(0);
    });
  });

  describe('골든: 서비스 상세·시뮬레이터', () => {
    it('자소서 업무 1건 원가 분포와 누수 라인 합', async () => {
      const d = (await getServiceDetail(db, 'resume'))!;
      expect(d.unit.baseShapeKrw).toBeCloseTo(538.2, 6);
      expect(d.unit.p50Krw).toBeCloseTo(538.2, 6);
      const l = d.leak;
      expect(
        Math.abs(l.normalKrw + l.failedKrw + l.retryKrw + l.abortedKrw - l.totalKrw),
      ).toBeLessThanOrEqual(2);
      expect(d.steps.map((s) => s.step)).toEqual(['analyze', 'critique', 'report', 'finalize']);
      expect(d.samples).toHaveLength(20);
      expect(d.samples[0]!.startedAt).toMatch(/^2026-12-10T\d{2}:\d{2}:\d{2}\+09:00$/);
    });

    it('Haiku 원가 비율은 정확히 1/3', async () => {
      const s = (await getSimulatorBase(db, 'resume'))!;
      expect(s.targetPriceRatio).toBeCloseTo(1 / 3, 12);
      expect(s.monthlyTraces).toBe(GOLDEN.resumeMonthlyTraces);
      expect(s.candidates.find((c) => c.model === 'claude-haiku-4-5')?.quality).toBe(90);
    });
  });

  describe('2단계: PR 원가 감시(시드)', () => {
    it('픽스처 6개를 실측 프로파일로 분석해 저장 — 게이트·보정 리포트', async () => {
      const prof = (await getTraceProfile(db, 'chatbot'))!;
      expect(prof).toMatchObject({
        model: 'gpt-4o',
        avgInputTokens: 5000,
        callsPerTrace: 1,
        source: 'measured',
        sampleTraces: 63_420,
      });
      const { rows, calibration } = await getPrChecks(db);
      expect(rows).toHaveLength(6);
      const by = Object.fromEntries(rows.map((r) => [r.prNumber, r]));
      expect(by[141]!.gate).toBe('warn');
      expect(by[142]!.deltaPct).toBeCloseTo(-11.1, 0);
      expect(by[144]!.detections).toHaveLength(0);
      expect(by[146]).toMatchObject({ gate: 'warn', wouldBlock: true });
      expect(calibration.n).toBe(4);
      expect(calibration.medianAbsErrorPct!).toBeLessThan(15);
    });
  });

  describe('3단계: 가드레일·ROI·프론티어', () => {
    it('규칙 엔진이 이번 달 일별 예상 소진율로 발동 이력을 재구성', async () => {
      const events = await getGuardrailEvents(db);
      const ev = events.map((e) => `${e.day} ${e.scopeName} ${e.kind}`);
      expect(ev).toContain('2026-12-03 자소서 첨삭 AI downgrade');
      expect(ev).toContain('2026-12-03 고객상담 챗봇 alert');
      expect(events.every((e) => e.observeOnly)).toBe(true);
    });

    it('규칙 저장: 검증 실패는 거부, 성공은 감사 로그 + 미리보기', async () => {
      const resume = (await getGuardrailRules(db)).find((r) => r.scope_id === 'svc_resume')!;
      const { id, scopeName: _s, updatedAt: _u, ...draft } = resume;
      expect((await saveGuardrailRule(db, { ...draft, alert_pct: 120 }, id)).ok).toBe(false);
      const pv = await previewGuardrail(db, { ...draft, downgrade_pct: 110, hardcap_pct: 130 });
      expect(pv.ok && pv.events.map((e) => e.kind)).toEqual(['alert']);
      expect((await saveGuardrailRule(db, { ...draft, cooldown_hours: 12 }, id)).ok).toBe(true);
      const created = await saveGuardrailRule(db, { ...draft, name: '복제 규칙' }, null);
      expect(created.ok && created.id).toBeGreaterThan(id);
      const audit = (await db.get(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'guardrail.%'",
      )) as { n: number };
      expect(Number(audit.n)).toBe(2);
    });

    it('행동 기반 ROI + 수락 이벤트 수집(원문 drop)', async () => {
      const r = (await getRoi(db, 'translate'))!;
      expect(r.total).toBe(37_332);
      expect(r.acceptancePct!.toFixed(1)).toBe('89.0');
      expect(r.goodAsIsPct!.toFixed(1)).toBe('62.0');
      expect(r.stdMinutes).toBe(10);
      const ins = await insertAcceptance(db, [
        { service: 'translate', action: 'accept', content: '비밀 문서' },
        { service: 'nope', action: 'accept' },
      ]);
      expect(ins).toMatchObject({ accepted: 1, dropped: ['content'], unknownServices: ['nope'] });
      expect(
        JSON.stringify(await db.get('SELECT * FROM acceptance_events ORDER BY id DESC LIMIT 1')),
      ).not.toContain('비밀');
    });

    it('프론티어: 현재 모델(Sonnet)과 지배된 후보(GPT-4.1)', async () => {
      const f = (await getFrontier(db, 'resume'))!;
      const base = f.points.find((p) => p.isBaseline)!;
      expect(base.model).toBe('claude-sonnet-4-5');
      expect(f.points.find((p) => p.model === 'gpt-4.1')).toMatchObject({
        onFrontier: false,
        dominatedBy: 'gemini-2.5-pro',
      });
      expect(f.points.find((p) => p.model === 'claude-haiku-4-5')!.unitKrw).toBeCloseTo(base.unitKrw / 3, 6);
    });
  });

  describe('ingest(Zero-Payload) — DB까지 PII가 가지 않는다', () => {
    it('금지 필드는 저장되지 않고 카운터만 오른다(같은 trace 재전송은 합산)', async () => {
      const ev = {
        trace_id: 'ing-1',
        service: 'chatbot',
        provider: 'openai',
        model: 'gpt-4o',
        input_tokens: 5000,
        output_tokens: 1500,
        started_at: '2026-12-10T09:00:00+09:00',
        status: 'ok',
        prompt: '주민등록번호 900101-1234567',
        messages: [{ role: 'user', content: '010-1234-5678' }],
      };
      const r = await ingestEvents(db, [ev]);
      expect(r.accepted).toBe(1);
      expect(r.dropped).toEqual(['prompt', 'messages']);
      await ingestEvents(db, [{ ...ev, is_retry: true, attempt: 2 }]);
      const rows = await db.all("SELECT * FROM llm_calls WHERE trace_uid = 'ing-1'");
      expect(rows).toHaveLength(2);
      expect(JSON.stringify(rows)).not.toMatch(/900101|1234-5678/);
      expect(Number((rows[0] as { cost_usd_micros: number }).cost_usd_micros)).toBe(27_500);
      const tr = (await db.get(
        "SELECT call_count, retry_count, cost_usd_micros FROM traces WHERE trace_uid = 'ing-1'",
      )) as Record<string, number>;
      expect([Number(tr.call_count), Number(tr.retry_count), Number(tr.cost_usd_micros)]).toEqual([
        2, 1, 55_000,
      ]);
      const cnt = (await db.get(
        "SELECT SUM(count) AS n FROM ingest_dropped_fields WHERE field = 'prompt'",
      )) as { n: number };
      expect(Number(cnt.n)).toBe(2);
      // 데모 테넌트 숫자는 바뀌지 않는다(sandbox 테넌트에 저장)
      expect((await getOverview(db)).kpi.costMicros).toBe(GOLDEN.costMicros);
    });
  });
});
