/**
 * 내 워크스페이스 — 실데이터 경로(SQLite: 별도 파일, PostgreSQL: 같은 DB의 다른 테넌트).
 *   TEST_DATABASE_URL=postgres://postgres:<비밀번호>@localhost:5432/marginproof 로 PG에서도.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeCsv } from '@marginproof/core';
import { sampleOpenAiUsageCsv } from '@marginproof/demo-data';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DB, openForWrite, openWorkspaceFile } from '../src/client';
import { buildChecks, getIntegrationHealth, type IntegrationHealth } from '../src/health';
import { ingestEvents } from '../src/ingest';
import { getCtx, getOverview, getServiceSummaries, getUserMargins, loadPriceBook } from '../src/queries';
import { resetDatabase } from '../src/seed';
import { withTenant } from '../src/sql';
import {
  createApiKey,
  createWorkspace,
  deleteImport,
  getWorkspace,
  importSubscriptions,
  listApiKeys,
  listImports,
  listPrices,
  listWorkspaceServices,
  recalcCosts,
  resetPrice,
  resolveApiKey,
  revokeApiKey,
  saveUsageImport,
  setTenantBudget,
  updateWorkspace,
  upsertPrice,
  upsertService,
  WORKSPACE_TENANT,
} from '../src/workspace';
import { GOLDEN } from './golden';

const PG_URL = process.env.TEST_DATABASE_URL ?? null;
const targets: [string, string | null][] = [
  ['SQLite', null],
  ...(PG_URL ? ([['PostgreSQL', PG_URL]] as [string, string][]) : []),
];
const T = WORKSPACE_TENANT;
const ref = (s: string) => createHash('sha256').update(s).digest('hex');

describe.each(targets)('%s', (_name, url) => {
  let demo: DB;
  let raw: DB;
  let ws: DB;
  const savedNow = process.env.MARGINPROOF_NOW;

  beforeAll(async () => {
    process.env.MARGINPROOF_NOW = '2026-12-15T03:00:00Z'; // KST 2026-12-15 12:00
    const dir = mkdtempSync(join(tmpdir(), 'mp-ws-'));
    await resetDatabase(join(dir, 'demo.db'), url);
    demo = await openForWrite(join(dir, 'demo.db'), url);
    raw = url ? demo : await openWorkspaceFile(join(dir, 'workspace.db'));
    ws = withTenant(raw, T);
  }, 180_000);

  afterAll(async () => {
    if (savedNow === undefined) delete process.env.MARGINPROOF_NOW;
    else process.env.MARGINPROOF_NOW = savedNow;
    if (raw !== demo) await raw?.close();
    await demo?.close();
  });

  it('워크스페이스가 없으면 getCtx가 안내 오류, 만들면 오늘 기준 이번 달', async () => {
    await expect(getCtx(ws)).rejects.toThrow('내 데이터로 시작');
    const info = await createWorkspace(raw, { name: '우리 회사', usdKrw: 1400 });
    expect(info).toMatchObject({ id: T, name: '우리 회사', usdKrw: 1400, month: 'auto', services: 0 });
    const ctx = await getCtx(ws);
    expect(ctx).toMatchObject({
      mode: 'workspace',
      month: '2026-12',
      elapsedDays: 15,
      monthDays: 31,
      firstDow: 2,
      today: '2026-12-15',
      isCurrentMonth: true,
      usdKrw: 1400,
    });
    expect(ctx.days).toHaveLength(15);
    // 지난달을 고르면 끝난 달 전체, 미래 달은 거부
    expect((await updateWorkspace(raw, T, { month: '2026-11' })).ok).toBe(true);
    expect(await getCtx(ws)).toMatchObject({ month: '2026-11', elapsedDays: 30, isCurrentMonth: false });
    expect((await updateWorkspace(raw, T, { month: '2027-01' })).ok).toBe(false);
    await updateWorkspace(raw, T, { month: 'auto' });
    expect((await getCtx(ws)).month).toBe('2026-12');
    // 데모는 그대로 seed 기준
    expect(await getCtx(demo)).toMatchObject({ mode: 'demo', month: '2026-12', elapsedDays: 10 });
  });

  it('서비스·예산 등록(검증 포함)', async () => {
    expect((await upsertService(raw, T, { slug: 'Bad Slug', name: 'x', primaryModel: 'gpt-4o' })).ok).toBe(
      false,
    );
    const r = await upsertService(raw, T, {
      slug: 'support-bot',
      name: '상담 봇',
      primaryModel: 'gpt-4o-mini',
      downgradeModel: 'gpt-4.1-mini',
      budgetKrw: 500_000,
    });
    expect(r).toEqual({ ok: true, id: `${T}:support-bot` });
    await upsertService(raw, T, {
      slug: 'writer',
      name: '글쓰기',
      kind: 'internal',
      primaryModel: 'claude-sonnet-4-5',
    });
    await setTenantBudget(raw, T, 2_000_000);
    const list = await listWorkspaceServices(raw, T);
    expect(list.map((s) => [s.slug, s.provider, s.budgetKrw])).toEqual([
      ['support-bot', 'openai', 500_000],
      ['writer', 'anthropic', null],
    ]);
  });

  it('API 키: 원문은 한 번만, 저장은 해시 — 폐기하면 거부', async () => {
    const k = await createApiKey(raw, T, 'prod');
    expect(k.key).toMatch(/^mp_live_[0-9A-Za-z]{30}$/);
    expect(k.prefix).toBe(`${k.key.slice(0, 12)}…`);
    const stored = (await raw.get('SELECT key_hash FROM api_keys WHERE id = ?', [k.id])) as {
      key_hash: string;
    };
    expect(stored.key_hash).toBe(createHash('sha256').update(k.key).digest('hex'));
    expect(JSON.stringify(await raw.all('SELECT * FROM api_keys'))).not.toContain(k.key);
    expect(await resolveApiKey(raw, k.key)).toBe(T);
    expect(await resolveApiKey(raw, 'mp_live_wrong')).toBeNull();
    expect(await resolveApiKey(raw, 'mp_local_dev')).toBeNull();
    expect(await revokeApiKey(raw, T, k.id)).toBe(true);
    expect(await resolveApiKey(raw, k.key)).toBeNull();
    expect((await listApiKeys(raw, T))[0]!.revokedAt).not.toBeNull();
  });

  it('수집: 한국 날짜로 저장 · 처음 보는 서비스 자동 생성 · 집계가 바로 화면에', async () => {
    const r = await ingestEvents(
      raw,
      [
        // 12/14 16:30 UTC = 12/15 01:30 KST → 12/15
        {
          trace_id: 'w1',
          service: 'support-bot',
          provider: 'openai',
          model: 'gpt-4o-mini',
          input_tokens: 40_000,
          output_tokens: 8_000,
          started_at: '2026-12-14T16:30:00Z',
          status: 'ok',
          user_ref: ref('kim'),
        },
        {
          trace_id: 'w1',
          service: 'support-bot',
          provider: 'openai',
          model: 'gpt-4o-mini',
          input_tokens: 10_000,
          output_tokens: 2_000,
          started_at: '2026-12-14T16:31:00Z',
          status: 'ok',
          is_retry: true,
          attempt: 2,
          user_ref: ref('kim'),
        },
        {
          trace_id: 'w2',
          service: 'new-feature',
          provider: 'anthropic',
          model: 'claude-haiku-4-5',
          input_tokens: 5_000,
          output_tokens: 1_000,
          started_at: '2026-12-10T01:00:00Z',
          status: 'ok',
        },
      ],
      T,
    );
    expect(r).toMatchObject({ accepted: 3, unpriced: 0 });
    const days = (await raw.all(
      'SELECT DISTINCT CAST(day AS TEXT) AS d FROM llm_calls WHERE tenant_id = ? ORDER BY d',
      [T],
    )) as { d: string }[];
    expect(days.map((d) => d.d.slice(0, 10))).toEqual(['2026-12-10', '2026-12-15']);
    const auto = (await listWorkspaceServices(raw, T)).find((s) => s.slug === 'new-feature')!;
    expect(auto).toMatchObject({
      autoCreated: true,
      provider: 'anthropic',
      primaryModel: 'claude-haiku-4-5',
    });
    const svc = (await getServiceSummaries(ws)).find((s) => s.slug === 'support-bot')!;
    // gpt-4o-mini $0.15/$0.60: 50,000×0.15 + 10,000×0.6 = 13,500 micros
    expect(svc).toMatchObject({ traces: 1, calls: 2, perCallTraces: 0, monthCostMicros: 13_500 });
    expect((await getOverview(ws)).kpi.costMicros).toBe(13_500 + 5_000 * 1 + 1_000 * 5);
    // 데모 숫자는 그대로
    expect((await getOverview(demo)).kpi.costMicros).toBe(GOLDEN.costMicros);
  });

  it('연동 확인: 실시간 이벤트·호출/업무·최근 목록', async () => {
    const h = await getIntegrationHealth(raw, T);
    expect(h).toMatchObject({ today: '2026-12-15', liveToday: 2, live7d: 3, csvImports: 0 });
    expect(h.lastLiveAt).toMatch(/^2026-12-1\d \d{2}:\d{2}$/);
    const bot = h.services.find((s) => s.slug === 'support-bot')!;
    expect(bot).toMatchObject({
      calls: 2,
      traces: 1,
      callsPerTrace: 2,
      perCallTraces: 0,
      liveCalls: 2,
      csvCalls: 0,
    });
    const nf = h.services.find((s) => s.slug === 'new-feature')!;
    expect(nf).toMatchObject({ calls: 1, traces: 1, untaggedTraces: 1 });
    expect(h.recent).toHaveLength(3);
    expect(h.recent.every((e) => e.source === 'live')).toBe(true);
    expect(h.recent.filter((e) => e.traceShort === 'w1')).toHaveLength(2);
    expect(h.recent.find((e) => e.traceShort === 'w2')!.hasUser).toBe(false);
    expect(h.checks[0]).toMatchObject({ tone: 'ok', title: '실시간 수집이 들어오고 있습니다' });
  });

  it('수집 멱등성: 같은 event_id 재전송은 호출·trace·집계 원가를 다시 더하지 않는다', async () => {
    const ev = {
      event_id: 'evt-retry-1',
      trace_id: 'idem-1',
      service: 'idem-bot',
      provider: 'openai',
      model: 'gpt-4o',
      input_tokens: 4_000,
      output_tokens: 1_200,
      started_at: '2026-12-15T01:00:00Z',
      status: 'ok',
      user_ref: ref('kim'),
    };
    // 같은 배치 안 중복 + 응답 유실 뒤 배치 전체 재전송
    expect(await ingestEvents(raw, [ev, ev], T)).toMatchObject({ accepted: 1, duplicates: 1 });
    expect(await ingestEvents(raw, [ev], T)).toMatchObject({ accepted: 0, duplicates: 1 });

    const calls = (await raw.get(
      "SELECT COUNT(*) AS n, SUM(cost_usd_micros) AS cost FROM llm_calls WHERE tenant_id = ? AND event_id = 'evt-retry-1'",
      [T],
    )) as { n: number; cost: number };
    expect([Number(calls.n), Number(calls.cost)]).toEqual([1, 22_000]);
    const trace = (await raw.get(
      "SELECT call_count, cost_usd_micros FROM traces WHERE tenant_id = ? AND trace_uid = 'idem-1'",
      [T],
    )) as { call_count: number; cost_usd_micros: number };
    expect([Number(trace.call_count), Number(trace.cost_usd_micros)]).toEqual([1, 22_000]);
    const rollup = (await raw.get(
      `SELECT SUM(calls) AS calls, SUM(cost_usd_micros) AS cost FROM rollup_daily
        WHERE tenant_id = ? AND service_id = ? AND day = '2026-12-15'`,
      [T, `${T}:idem-bot`],
    )) as { calls: number; cost: number };
    expect([Number(rollup.calls), Number(rollup.cost)]).toEqual([1, 22_000]);

    // event_id는 테넌트 범위에서만 유일하다
    expect(await ingestEvents(raw, [ev], 'sandbox')).toMatchObject({ accepted: 1, duplicates: 0 });
  });

  it('구독 매출: 64자 hex만 · 없는 서비스 거부 · 유저 마진에 반영', async () => {
    const res = await importSubscriptions(raw, T, [
      { userRef: ref('kim'), service: 'support-bot', plan: 'Pro', feeKrw: 19_000 },
      { userRef: ref('lee'), service: '상담 봇', plan: 'Basic', feeKrw: 9_900, billingPeriod: 'monthly' },
      { userRef: 'kim@example.com', service: 'support-bot', plan: 'Pro', feeKrw: 19_000 },
      { userRef: ref('park'), service: 'nope', plan: 'Pro', feeKrw: 1 },
    ]);
    expect(res).toMatchObject({ accepted: 2, unknownServices: ['nope'], total: 2 });
    expect(res.rejected.map((r) => r.index)).toEqual([2, 3]);
    expect(
      JSON.stringify(await raw.all('SELECT * FROM subscriptions WHERE tenant_id = ?', [T])),
    ).not.toContain('kim@');
    const m = await getUserMargins(ws, { service: 'support-bot' });
    expect(m.summary.users).toBe(2);
    const kim = m.rows.find((u) => u.userRef === ref('kim'))!;
    expect(kim.revenueKrw).toBe(19_000);
    // replace 모드는 목록을 통째로 바꾼다
    expect(
      (
        await importSubscriptions(raw, T, [
          { userRef: ref('kim'), service: 'support-bot', plan: 'Pro', feeKrw: 25_000 },
        ])
      ).total,
    ).toBe(1);
  });

  it('CSV 저장: 합계 행은 요청 수만큼 업무로 · 금액 합계 1원도 안 틀림 · 중복 거부 · 되돌리기', async () => {
    const csv = sampleOpenAiUsageCsv();
    const a = analyzeCsv(csv, {
      usdKrw: 1400,
      priceBook: await loadPriceBook(raw, T),
      collect: true,
      fileName: 'openai.csv',
    });
    expect(a.requestCountKnown).toBe(true);
    const sha = createHash('sha256').update(csv).digest('hex');
    const before = (await getWorkspace(raw, T))!.calls;
    const rollTraces = async () =>
      Number(
        (
          (await raw.get('SELECT COALESCE(SUM(traces), 0) AS t FROM rollup_daily WHERE tenant_id = ?', [
            T,
          ])) as { t: number }
        ).t,
      );
    const rolledBefore = await rollTraces();
    const r = await saveUsageImport(raw, T, {
      fileName: 'openai.csv',
      sha256: sha,
      records: a.records!,
      requestCountKnown: true,
    });
    expect(r.ok).toBe(true);
    expect(r.tasks).toBe(a.requests);
    expect(r.costMicros).toBe(a.totalMicros);
    const sum = (await raw.get(
      "SELECT SUM(cost_usd_micros) AS s, COUNT(*) AS n FROM llm_calls WHERE tenant_id = ? AND trace_uid LIKE 'csv:%'",
      [T],
    )) as { s: number; n: number };
    expect(Number(sum.s)).toBe(a.totalMicros);
    expect(Number(sum.n)).toBe(a.requests);
    // 집계표의 업무 수도 요청 수만큼 늘었다(CSV의 support-bot은 이미 등록한 서비스와 합쳐진다)
    expect((await rollTraces()) - rolledBefore).toBe(a.requests);
    expect((await listWorkspaceServices(raw, T)).filter((s) => s.slug === 'support-bot')).toHaveLength(1);
    expect(
      (
        await saveUsageImport(raw, T, {
          fileName: 'again.csv',
          sha256: sha,
          records: a.records!,
          requestCountKnown: true,
        })
      ).error,
    ).toContain('이미 저장한');
    expect(
      (
        await saveUsageImport(raw, T, {
          fileName: 'x.csv',
          sha256: 'x',
          records: a.records!,
          requestCountKnown: false,
        })
      ).error,
    ).toContain('요청 수');
    const imports = await listImports(raw, T);
    expect(imports[0]).toMatchObject({
      fileName: 'openai.csv',
      requests: a.requests,
      costMicros: a.totalMicros,
      // 샘플 파일엔 trace_id가 없다 → 호출 1건 = 업무 1건
      tasks: a.requests,
      calls: a.requests,
      perCallTasks: a.hasTraceId ? 0 : a.requests,
    });
    expect(a.hasTraceId).toBe(false);
    const synth = (await raw.get(
      "SELECT COUNT(*) AS n FROM traces WHERE tenant_id = ? AND synthetic = 1 AND trace_uid LIKE 'csv:%'",
      [T],
    )) as { n: unknown };
    expect(Number(synth.n)).toBe(a.requests);
    expect((await getWorkspace(raw, T))!.months[0]).toMatch(/^\d{4}-\d{2}$/);
    expect(await deleteImport(raw, T, imports[0]!.id)).toBe(true);
    expect((await getWorkspace(raw, T))!.calls).toBe(before);
    expect(await rollTraces()).toBe(rolledBefore);
  }, 60_000);

  it('단가표: 워크스페이스만 덮어쓰기 → 재계산 → 기본값 되돌리기 (데모 단가는 그대로)', async () => {
    expect(
      (
        await upsertPrice(raw, T, {
          provider: 'openai',
          model: 'gpt-4o-mini',
          effectiveFrom: '2026-01-01',
          input: 0.3,
          output: 1.2,
        })
      ).ok,
    ).toBe(true);
    expect((await listPrices(raw, T)).find((p) => p.model === 'gpt-4o-mini')).toMatchObject({
      source: 'custom',
      input: 0.3,
      output: 1.2,
    });
    const r = await recalcCosts(raw, T);
    expect(r.changed).toBe(2);
    expect((await getServiceSummaries(ws)).find((s) => s.slug === 'support-bot')!.monthCostMicros).toBe(
      27_000,
    );
    // 데모(공통표)는 영향 없음
    expect((await loadPriceBook(demo)).find('gpt-4o-mini', '2026-12-01')!.inputMicro).toBe(150_000);
    expect(await resetPrice(raw, T, 'gpt-4o-mini')).toBe(true);
    await recalcCosts(raw, T);
    expect((await getServiceSummaries(ws)).find((s) => s.slug === 'support-bot')!.monthCostMicros).toBe(
      13_500,
    );
    expect(
      (await upsertPrice(raw, T, { provider: 'x', model: '', effectiveFrom: 'nope', input: -1, output: 1 }))
        .ok,
    ).toBe(false);
    // $0.0375/M 같은 세밀한 단가도 micro 단위로 보존된다(milli였다면 0.038로 반올림)
    expect(
      (
        await upsertPrice(raw, T, {
          provider: 'other',
          model: 'fine-model',
          effectiveFrom: '2026-01-01',
          input: 0.0375,
          output: 0.15,
        })
      ).ok,
    ).toBe(true);
    expect((await listPrices(raw, T)).find((p) => p.model === 'fine-model')!.input).toBe(0.0375);
    expect((await loadPriceBook(raw, T)).find('fine-model')!.inputMicro).toBe(37_500);
    expect(await resetPrice(raw, T, 'fine-model')).toBe(true);
  });
});

describe('연동 확인 규칙', () => {
  const base = (over: Partial<IntegrationHealth['services'][number]> = {}): IntegrationHealth => ({
    today: '2026-12-15',
    windowFrom: '2026-11-16',
    lastLiveAt: '2026-12-15 10:00',
    liveToday: 30,
    live7d: 200,
    lastCsvAt: null,
    csvImports: 0,
    activeKeys: 1,
    services: [
      {
        slug: 'bot',
        name: '상담 봇',
        calls: 0,
        traces: 0,
        callsPerTrace: null,
        ratioBasis: null,
        perCallTraces: 0,
        untaggedTraces: 0,
        unpricedCalls: 0,
        spanKinds: 0,
        liveCalls: 0,
        csvCalls: 0,
        ...over,
      },
    ],
    recent: [],
    checks: [],
  });
  it('데이터가 없으면 안내 하나만 — 키가 없으면 키부터', () => {
    const empty = { ...base(), lastLiveAt: null, liveToday: 0, live7d: 0, activeKeys: 0 };
    const c = buildChecks(empty);
    expect(c).toHaveLength(1);
    expect(c[0]!.body).toContain('API 키를 발급');
  });
  it('trace_id 없는 CSV 업무는 경고(비율 포함)', () => {
    const c = buildChecks(
      base({ calls: 100, traces: 100, callsPerTrace: 1, perCallTraces: 40, csvCalls: 100 }),
    );
    const w = c.find((x) => x.title.includes('호출 1건 = 업무 1건'))!;
    expect(w.tone).toBe('warn');
    expect(w.body).toContain('40%');
  });
  it('실시간인데 호출/업무 1.00·단계 1종이면 참고 안내, 단계가 여러 개면 안내 없음', () => {
    const one = buildChecks(base({ calls: 50, traces: 50, callsPerTrace: 1, liveCalls: 50, spanKinds: 1 }));
    expect(one.some((x) => x.tone === 'info' && x.title.includes('1.00'))).toBe(true);
    const multi = buildChecks(base({ calls: 50, traces: 50, callsPerTrace: 1, liveCalls: 50, spanKinds: 3 }));
    expect(multi.some((x) => x.title.includes('1.00'))).toBe(false);
  });
  it('유저 ID 없는 업무 20% 초과·단가 없는 모델·7일 무수집은 경고', () => {
    const c = buildChecks({
      ...base({
        calls: 30,
        traces: 20,
        callsPerTrace: 1.5,
        untaggedTraces: 10,
        unpricedCalls: 3,
        liveCalls: 30,
      }),
      liveToday: 0,
      live7d: 0,
    });
    expect(c.filter((x) => x.tone === 'warn').map((x) => x.title)).toEqual([
      '최근 7일 동안 실시간 이벤트가 없습니다',
      '상담 봇: 유저 ID가 없는 업무 50%',
      '상담 봇: 단가표에 없는 모델로 3건',
    ]);
  });
});

describe('보조 계산', () => {
  it('월 중간에 수집을 시작하면 첫 데이터 날부터 예측한다(앞쪽 0일을 평균에 넣지 않음)', async () => {
    const { forecastFrom } = await import('../src/queries');
    const ctx = { monthDays: 31, firstDow: 2 } as Parameters<typeof forecastFrom>[1];
    // 1~5일 수집 전(0), 6~10일 매일 1,000
    const fc = forecastFrom([0, 0, 0, 0, 0, 1000, 1000, 1000, 1000, 1000], ctx);
    expect(fc.forecastKrw).toBe(5000 + 21 * 1000);
    expect(fc.futureDailyKrw).toHaveLength(21);
    expect(fc.elapsedDays).toBe(10);
    expect(fc.p10Krw).toBe(fc.forecastKrw); // 변동 0 → 구간 폭 0
    // 1일부터 데이터가 있으면 기존 계산 그대로
    const full = forecastFrom(Array(10).fill(1000), ctx);
    expect(full.forecastKrw).toBe(31_000);
    // 아직 데이터가 없으면 0
    expect(forecastFrom(Array(10).fill(0), ctx).forecastKrw).toBe(0);
  });

  it('kstStamp: SQLite UTC·PG +09:00 둘 다 한국 시간으로', async () => {
    const { kstStamp } = await import('../src/workspace');
    expect(kstStamp('2026-12-10 08:57:12')).toBe('2026-12-10 17:57');
    expect(kstStamp('2026-12-10T17:57:12+09:00')).toBe('2026-12-10 17:57');
    expect(kstStamp('2026-12-31 15:30:00')).toBe('2027-01-01 00:30');
  });

  it('slugify: 영문은 그대로, 한글 이름은 해시', async () => {
    const { slugify } = await import('../src/workspace');
    expect(slugify('Support Bot v2')).toBe('support-bot-v2');
    expect(slugify('상담 봇')).toMatch(/^svc-[0-9a-f]{6}$/);
  });
});
