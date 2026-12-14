/**
 * 조회 계층 — DB에서 집계값을 읽고, 계산은 전부 @marginproof/core에 맡긴다.
 * (원가 계산이 두 벌이 되면 숫자가 갈라진다: core 밖에서 원가를 계산하지 않는다)
 */
import {
  type BurnLevel,
  burnLevel,
  type CallStatus,
  callCostMicros,
  computeUserMargin,
  forecastMonth,
  histogram,
  leakBreakdown,
  type ModelPrice,
  microsToKrw,
  PriceBook,
  percentile,
  projectedBurnPct,
  serviceMargin,
  stepBreakdown,
  type UserMarginResult,
  type UserState,
  unitCostSummary,
} from '@marginproof/core';
import type { DB } from './client';
import { ensurePricePrecision } from './migrations';
import { TENANT } from './seed';
import { tenantOf } from './sql';

// ── 컨텍스트 ─────────────────────────────────────────────────────
export interface Ctx {
  tenantId: string;
  /** demo = 가상 회사 하루마켓(seed 고정), workspace = 내 데이터 */
  mode: 'demo' | 'workspace';
  company: string;
  month: string;
  monthDays: number;
  elapsedDays: number;
  firstDow: number;
  usdKrw: number;
  from: string;
  to: string;
  days: string[];
  /** 오늘(KST) — 데모는 시나리오 기준일 */
  today: string;
  /** 기준 월이 오늘이 속한 달인가(아니면 지난달: 예측 없이 실제 합계) */
  isCurrentMonth: boolean;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 오늘(한국 시간). 테스트·시연용으로 MARGINPROOF_NOW(ISO)로 바꿀 수 있다 */
export function kstToday(
  now: Date = process.env.MARGINPROOF_NOW ? new Date(process.env.MARGINPROOF_NOW) : new Date(),
): string {
  const k = new Date(now.getTime() + 9 * 3600_000);
  return `${k.getUTCFullYear()}-${pad2(k.getUTCMonth() + 1)}-${pad2(k.getUTCDate())}`;
}

/** ISO 시각 → 한국 날짜(YYYY-MM-DD) — 집계 키 */
export function kstDay(iso: string | Date): string {
  return kstToday(typeof iso === 'string' ? new Date(iso) : iso);
}

function monthInfo(month: string): { monthDays: number; firstDow: number } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return {
    monthDays: new Date(Date.UTC(y, m, 0)).getUTCDate(),
    firstDow: new Date(Date.UTC(y, m - 1, 1)).getUTCDay(),
  };
}

export class WorkspaceMissingError extends Error {
  constructor(tenantId: string) {
    super(`워크스페이스가 아직 없습니다(${tenantId}). 설정에서 「내 데이터로 시작」을 누르세요.`);
  }
}

export async function getCtx(db: DB): Promise<Ctx> {
  const scoped = tenantOf(db);
  if (scoped && scoped !== TENANT) return workspaceCtx(db, scoped);
  const row = (await db.get("SELECT value FROM meta WHERE key = 'scenario'")) as
    | { value: string }
    | undefined;
  if (!row) throw new Error('scenario 메타가 없습니다. pnpm db:reset을 실행하세요.');
  const s = JSON.parse(row.value) as {
    company: string;
    month: string;
    monthDays: number;
    elapsedDays: number;
    firstDow: number;
    usdKrw: number;
    tenantId: string;
  };
  const days = Array.from({ length: s.elapsedDays }, (_, i) => `${s.month}-${pad2(i + 1)}`);
  return {
    tenantId: s.tenantId ?? TENANT,
    mode: 'demo',
    company: s.company,
    month: s.month,
    monthDays: s.monthDays,
    elapsedDays: s.elapsedDays,
    firstDow: s.firstDow,
    usdKrw: s.usdKrw,
    from: days[0]!,
    to: days.at(-1)!,
    days,
    today: days.at(-1)!,
    isCurrentMonth: true,
  };
}

/** 내 워크스페이스: 기준 월(기본 = 오늘이 속한 달)의 1일 ~ 오늘(지난달이면 말일) */
async function workspaceCtx(db: DB, tenantId: string): Promise<Ctx> {
  const t = (await db.get('SELECT id, name, usd_krw FROM tenants WHERE id = ?', [tenantId])) as
    | { id: string; name: string; usd_krw: number }
    | undefined;
  if (!t) throw new WorkspaceMissingError(tenantId);
  const today = kstToday();
  const nowMonth = today.slice(0, 7);
  const sel = (
    (await db.get('SELECT value FROM meta WHERE key = ?', [`ws_month:${tenantId}`])) as
      | { value: string }
      | undefined
  )?.value;
  // 미래 달이나 잘못된 값이면 이번 달
  const month = sel && /^\d{4}-\d{2}$/.test(sel) && sel <= nowMonth ? sel : nowMonth;
  const { monthDays, firstDow } = monthInfo(month);
  const isCurrentMonth = month === nowMonth;
  const elapsedDays = isCurrentMonth ? Number(today.slice(8, 10)) : monthDays;
  const days = Array.from({ length: elapsedDays }, (_, i) => `${month}-${pad2(i + 1)}`);
  return {
    tenantId,
    mode: 'workspace',
    company: t.name,
    month,
    monthDays,
    elapsedDays,
    firstDow,
    usdKrw: Number(t.usd_krw),
    from: days[0]!,
    to: days.at(-1)!,
    days,
    today,
    isCurrentMonth,
  };
}

/**
 * 단가표. 공통 기본표(tenant_id = '') 위에, 워크스페이스가 고친 모델은 그 워크스페이스 행만 쓴다.
 * tenantId를 안 주면 연결 핸들의 테넌트(없으면 공통표만).
 */
export async function loadPriceBook(
  db: DB,
  tenantId: string | null = tenantOf(db) ?? null,
): Promise<PriceBook> {
  await ensurePricePrecision(db);
  const rows = (await db.all("SELECT * FROM model_pricing WHERE tenant_id = '' OR tenant_id = ?", [
    tenantId ?? '',
  ])) as {
    tenant_id: string;
    provider: ModelPrice['provider'];
    model: string;
    label: string;
    effective_from: string;
    input_milli: number;
    output_milli: number;
    cached_input_milli: number | null;
    cache_write_milli: number | null;
    input_micro?: number | null;
    output_micro?: number | null;
    cached_input_micro?: number | null;
    cache_write_micro?: number | null;
    source_note: string | null;
  }[];
  const overridden = new Set(rows.filter((r) => r.tenant_id !== '' && tenantId).map((r) => r.model));
  return new PriceBook(
    rows
      .filter((r) => (overridden.has(r.model) ? r.tenant_id !== '' : true))
      .map((r) => ({
        provider: r.provider,
        model: r.model,
        label: r.label,
        effectiveFrom: String(r.effective_from).slice(0, 10),
        // micro 컬럼이 없는 구 DB(읽기 전용 데모 등)는 milli×1000 폴백
        inputMicro: Number(r.input_micro ?? r.input_milli * 1000),
        outputMicro: Number(r.output_micro ?? r.output_milli * 1000),
        cachedInputMicro:
          r.cached_input_micro ?? (r.cached_input_milli === null ? undefined : r.cached_input_milli * 1000),
        cacheWriteMicro:
          r.cache_write_micro ?? (r.cache_write_milli === null ? undefined : r.cache_write_milli * 1000),
        sourceNote: r.source_note ?? '',
      })),
  );
}

/**
 * 월말 예측. 월 중간에 수집을 시작했으면(앞쪽 날이 모두 0) 첫 데이터가 있는 날부터 예측한다 —
 * 수집 전 날을 "0원 쓴 날"로 치면 평균이 낮아지고 구간이 부풀기 때문. 결과의 일별 배열·합계는 월 전체 기준.
 */
export function forecastFrom(dailyMicros: number[], ctx: Ctx): ReturnType<typeof forecastMonth> {
  const lead = dailyMicros.findIndex((v) => v > 0);
  if (lead <= 0)
    return forecastMonth({ dailyKrw: dailyMicros, monthDays: ctx.monthDays, firstDow: ctx.firstDow });
  const fc = forecastMonth({
    dailyKrw: dailyMicros.slice(lead),
    monthDays: ctx.monthDays - lead,
    firstDow: (ctx.firstDow + lead) % 7,
  });
  return { ...fc, elapsedDays: dailyMicros.length };
}

// ── 서비스 요약 ──────────────────────────────────────────────────
interface ServiceRow {
  id: string;
  slug: string;
  name: string;
  kind: 'customer' | 'internal';
  provider: string;
  primary_model: string;
  downgrade_model: string | null;
  owner_team: string | null;
  steps: string;
  quality_rule: string;
}

export interface ServiceSummary {
  id: string;
  slug: string;
  name: string;
  kind: 'customer' | 'internal';
  model: string;
  modelLabel: string;
  downgradeModel: string | null;
  ownerTeam: string | null;
  steps: string[];
  qualityRule: string;
  traces: number;
  successTraces: number;
  calls: number;
  /** trace_id 없이 '호출 1건 = 업무 1건'으로 센 업무(CSV). 0보다 크면 업무 1건 원가가 낮게 보일 수 있다 */
  perCallTraces: number;
  /** 업무 1건 평균 원가(원, 소수 포함 — 표시 시 roundUnitCostKrw) */
  unitCostKrw: number | null;
  monthCostMicros: number;
  monthCostKrw: number;
  forecastMicros: number | null;
  forecastKrw: number | null;
  forecastBandKrw: [number, number] | null;
  /** 추세 감지(경과 7일 이상) — 있으면 구간을 추세 쪽으로 넓힌 상태 */
  forecastTrend: 'up' | 'down' | null;
  monthlyTraces: number;
  budgetKrw: number | null;
  burnPct: number | null;
  burnLevel: BurnLevel;
  revenueKrw: number;
  paidUsers: number;
  marginKrw: number | null;
  marginPct: number | null;
  acceptancePct: number | null;
  goodAsIsPct: number | null;
  dailyMicros: number[];
}

async function services(db: DB, ctx: Ctx): Promise<ServiceRow[]> {
  return (await db.all('SELECT * FROM services WHERE tenant_id = ? ORDER BY sort_order', [
    ctx.tenantId,
  ])) as ServiceRow[];
}

export async function getServiceSummaries(db: DB, ctxIn?: Ctx): Promise<ServiceSummary[]> {
  const ctx = ctxIn ?? (await getCtx(db));
  const book = await loadPriceBook(db);
  const roll = (await db.all(
    `SELECT service_id, day, calls, traces, success_traces, cost_usd_micros FROM rollup_daily
        WHERE tenant_id = ? AND day BETWEEN ? AND ?`,
    [ctx.tenantId, ctx.from, ctx.to],
  )) as {
    service_id: string;
    day: string;
    calls: number;
    traces: number;
    success_traces: number;
    cost_usd_micros: number;
  }[];
  const budgets = new Map(
    (
      (await db.all(
        "SELECT scope_id, amount_krw FROM budget_rules WHERE tenant_id = ? AND scope_type = 'service'",
        [ctx.tenantId],
      )) as {
        scope_id: string;
        amount_krw: number;
      }[]
    ).map((b) => [b.scope_id, b.amount_krw]),
  );
  const revenue = new Map(
    (
      (await db.all(
        `SELECT service_id, SUM(CASE WHEN billing_period='annual' THEN fee_krw/12 ELSE fee_krw END) AS rev, COUNT(*) AS n
           FROM subscriptions WHERE tenant_id = ? AND status = 'active' AND fee_krw > 0 GROUP BY service_id`,
        [ctx.tenantId],
      )) as { service_id: string; rev: number; n: number }[]
    ).map((r) => [r.service_id, r]),
  );
  const acceptance = new Map(
    (
      (await db.all(
        `SELECT service_id,
                SUM(CASE WHEN accepted='accept' THEN 1 ELSE 0 END) AS a, SUM(CASE WHEN accepted='edit' THEN 1 ELSE 0 END) AS e, COUNT(accepted) AS n
           FROM llm_calls WHERE tenant_id = ? AND accepted IS NOT NULL AND day BETWEEN ? AND ? GROUP BY service_id`,
        [ctx.tenantId, ctx.from, ctx.to],
      )) as { service_id: string; a: number; e: number; n: number }[]
    ).map((r) => [r.service_id, r]),
  );

  const perCall = new Map(
    (
      (await db.all(
        `SELECT service_id, SUM(synthetic) AS n FROM traces
           WHERE tenant_id = ? AND synthetic = 1 AND day BETWEEN ? AND ? GROUP BY service_id`,
        [ctx.tenantId, ctx.from, ctx.to],
      )) as { service_id: string; n: unknown }[]
    ).map((r) => [r.service_id, Number(r.n ?? 0)]),
  );

  return (await services(db, ctx)).map((s) => {
    const rows = roll.filter((r) => r.service_id === s.id);
    const dailyMicros = ctx.days.map((d) => rows.find((r) => r.day === d)?.cost_usd_micros ?? 0);
    const traces = rows.reduce((a, r) => a + r.traces, 0);
    const success = rows.reduce((a, r) => a + r.success_traces, 0);
    const calls = rows.reduce((a, r) => a + r.calls, 0);
    const micros = dailyMicros.reduce((a, b) => a + b, 0);
    const fc = forecastFrom(dailyMicros, ctx);
    const forecastKrw = fc.forecastKrw === null ? null : microsToKrw(fc.forecastKrw, ctx.usdKrw);
    const budget = budgets.get(s.id) ?? null;
    const burn = budget === null ? null : projectedBurnPct(forecastKrw, budget);
    const rev = revenue.get(s.id);
    const revenueKrw = rev?.rev ?? 0;
    const m = s.kind === 'customer' && forecastKrw !== null ? serviceMargin(revenueKrw, forecastKrw) : null;
    const acc = acceptance.get(s.id);
    return {
      id: s.id,
      slug: s.slug,
      name: s.name,
      kind: s.kind,
      model: s.primary_model,
      modelLabel: book.label(s.primary_model),
      downgradeModel: s.downgrade_model,
      ownerTeam: s.owner_team,
      steps: JSON.parse(s.steps) as string[],
      qualityRule: s.quality_rule,
      traces,
      successTraces: success,
      calls,
      perCallTraces: perCall.get(s.id) ?? 0,
      unitCostKrw: traces ? (micros * ctx.usdKrw) / 1e6 / traces : null,
      monthCostMicros: micros,
      monthCostKrw: microsToKrw(micros, ctx.usdKrw),
      forecastMicros: fc.forecastKrw,
      forecastKrw,
      forecastBandKrw:
        fc.p10Krw === null || fc.p90Krw === null
          ? null
          : [microsToKrw(fc.p10Krw, ctx.usdKrw), microsToKrw(fc.p90Krw, ctx.usdKrw)],
      forecastTrend: fc.trend,
      monthlyTraces: Math.round((traces * ctx.monthDays) / ctx.elapsedDays),
      budgetKrw: budget,
      burnPct: burn,
      burnLevel: burnLevel(burn),
      revenueKrw,
      paidUsers: rev?.n ?? 0,
      marginKrw: m?.marginKrw ?? null,
      marginPct: m?.marginPct ?? null,
      acceptancePct: acc?.n ? ((acc.a + acc.e) / acc.n) * 100 : null,
      goodAsIsPct: acc?.n ? (acc.a / acc.n) * 100 : null,
      dailyMicros,
    };
  });
}

// ── 전사 종합 ────────────────────────────────────────────────────
export interface Overview {
  company: string;
  range: { from: string; to: string; elapsedDays: number; monthDays: number };
  usdKrw: number;
  kpi: {
    costKrw: number;
    costMicros: number;
    avgDailyKrw: number;
    forecastKrw: number | null;
    forecastBandKrw: [number, number] | null;
    forecastTrend: 'up' | 'down' | null;
    forecastMethod: string;
    budgetKrw: number;
    projectedBurnPct: number | null;
    burnLevel: BurnLevel;
    aiMarginPct: number | null;
    aiMarginKrw: number | null;
    customerRevenueKrw: number;
    customerForecastKrw: number;
    deficitUsers: number;
    recoverableUsers: number;
    pendingUsers: number;
    watchUsers: number;
    taggingMissingPct: number;
    unpricedCalls: number;
  };
  daily: {
    day: string;
    actualKrw: number | null;
    forecastKrw: number | null;
    bandLowKrw: number | null;
    bandHighKrw: number | null;
    byService: Record<string, number>;
  }[];
  services: ServiceSummary[];
}

export async function getOverview(db: DB, ctxIn?: Ctx): Promise<Overview> {
  const ctx = ctxIn ?? (await getCtx(db));
  const svcs = await getServiceSummaries(db, ctx);
  const dailyMicros = ctx.days.map((_, i) => svcs.reduce((a, s) => a + (s.dailyMicros[i] ?? 0), 0));
  const totalMicros = dailyMicros.reduce((a, b) => a + b, 0);
  const fc = forecastFrom(dailyMicros, ctx);
  const forecastKrw = fc.forecastKrw === null ? null : microsToKrw(fc.forecastKrw, ctx.usdKrw);
  const companyBudget =
    (
      (await db.get("SELECT amount_krw FROM budget_rules WHERE tenant_id = ? AND scope_type = 'tenant'", [
        ctx.tenantId,
      ])) as { amount_krw: number } | undefined
    )?.amount_krw ?? 0;
  const burn = projectedBurnPct(forecastKrw, companyBudget);

  const customer = svcs.filter((s) => s.kind === 'customer');
  const custRevenue = customer.reduce((a, s) => a + s.revenueKrw, 0);
  const custForecast = customer.reduce((a, s) => a + (s.forecastKrw ?? 0), 0);
  const margin = serviceMargin(custRevenue, custForecast);

  const users = await getUserMargins(db, {}, ctx);
  const untagged = (await db.get(
    'SELECT SUM(untagged_traces) AS u, SUM(traces) AS t FROM rollup_daily WHERE tenant_id = ?',
    [ctx.tenantId],
  )) as { u: number; t: number };
  const unpriced = (
    (await db.get('SELECT COUNT(*) AS n FROM llm_calls WHERE tenant_id = ? AND priced = 0', [
      ctx.tenantId,
    ])) as { n: number }
  ).n;

  // 차트: 실제(1~경과일) + 예측(남은 날, 균등 분배) + p10~p90 음영(누적 불확실성을 일 단위로 환산)
  const remaining = ctx.monthDays - ctx.elapsedDays;
  const bandPerDay =
    fc.p10Krw !== null && fc.forecastKrw !== null && remaining > 0
      ? microsToKrw(Math.round((fc.forecastKrw - fc.p10Krw) / Math.sqrt(remaining)), ctx.usdKrw)
      : 0;
  const daily: Overview['daily'] = [];
  ctx.days.forEach((day, i) => {
    const byService: Record<string, number> = {};
    for (const s of svcs) byService[s.slug] = microsToKrw(s.dailyMicros[i] ?? 0, ctx.usdKrw);
    daily.push({
      day,
      actualKrw: microsToKrw(dailyMicros[i] ?? 0, ctx.usdKrw),
      forecastKrw: null,
      bandLowKrw: null,
      bandHighKrw: null,
      byService,
    });
  });
  fc.futureDailyKrw.forEach((m, k) => {
    const d = ctx.elapsedDays + k + 1;
    const v = microsToKrw(m, ctx.usdKrw);
    daily.push({
      day: `${ctx.month}-${String(d).padStart(2, '0')}`,
      actualKrw: null,
      forecastKrw: v,
      bandLowKrw: Math.max(0, v - bandPerDay),
      bandHighKrw: v + bandPerDay,
      byService: {},
    });
  });

  return {
    company: ctx.company,
    range: { from: ctx.from, to: ctx.to, elapsedDays: ctx.elapsedDays, monthDays: ctx.monthDays },
    usdKrw: ctx.usdKrw,
    kpi: {
      costKrw: microsToKrw(totalMicros, ctx.usdKrw),
      costMicros: totalMicros,
      avgDailyKrw: microsToKrw(Math.round(totalMicros / ctx.elapsedDays), ctx.usdKrw),
      forecastKrw,
      forecastBandKrw:
        fc.p10Krw === null || fc.p90Krw === null
          ? null
          : [microsToKrw(fc.p10Krw, ctx.usdKrw), microsToKrw(fc.p90Krw, ctx.usdKrw)],
      forecastTrend: fc.trend,
      forecastMethod: fc.method,
      budgetKrw: companyBudget,
      projectedBurnPct: burn,
      burnLevel: burnLevel(burn),
      aiMarginPct: margin.marginPct,
      aiMarginKrw: margin.marginKrw,
      customerRevenueKrw: custRevenue,
      customerForecastKrw: custForecast,
      deficitUsers: users.summary.deficit,
      recoverableUsers: users.summary.recoverable,
      pendingUsers: users.summary.pending,
      watchUsers: users.summary.watch,
      taggingMissingPct: untagged.t ? (untagged.u / untagged.t) * 100 : 0,
      unpricedCalls: unpriced,
    },
    daily,
    services: svcs,
  };
}

// ── 유저 마진 ────────────────────────────────────────────────────
export interface UserMarginRow extends UserMarginResult {
  service: string;
  serviceName: string;
  shortId: string;
  subscribedOn: string;
  /** 경량 모델 강등 시 예상 원가(원) */
  downgradeCostKrw: number | null;
  downgradeMarginKrw: number | null;
}

export interface UserMarginsResult {
  rows: UserMarginRow[];
  summary: {
    users: number;
    deficit: number;
    deficitLossKrw: number;
    watch: number;
    pending: number;
    pendingNew: number;
    pendingSample: number;
    pendingNegative: number;
    normal: number;
    /** 강등하면 흑자로 돌아서는 적자 유저 수 */
    recoverable: number;
    freeUsers: number;
    freeUsersCostKrw: number;
    freeUsersProjectedKrw: number;
  };
  histogram: { from: number; to: number; count: number }[];
}

export async function getUserMargins(
  db: DB,
  filter: { service?: string; state?: UserState | 'all' } = {},
  ctxIn?: Ctx,
): Promise<UserMarginsResult> {
  const ctx = ctxIn ?? (await getCtx(db));
  const svcRows = (await services(db, ctx)).filter(
    (s) => s.kind === 'customer' && (!filter.service || s.slug === filter.service),
  );
  const book = await loadPriceBook(db);
  const rows: UserMarginRow[] = [];
  let freeUsers = 0;
  let freeMicros = 0;
  for (const s of svcRows) {
    const subs = (await db.all(
      `SELECT user_ref, short_id, plan_name, billing_period, fee_krw, started_at, whitelisted FROM subscriptions
          WHERE tenant_id = ? AND service_id = ? AND status = 'active'`,
      [ctx.tenantId, s.id],
    )) as {
      user_ref: string;
      short_id: string;
      plan_name: string;
      billing_period: string;
      fee_krw: number;
      started_at: string;
      whitelisted: number;
    }[];
    const usage = (await db.all(
      `SELECT user_ref, day, traces, calls, cost_usd_micros FROM user_usage_daily
          WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ?`,
      [ctx.tenantId, s.id, ctx.from, ctx.to],
    )) as {
      user_ref: string;
      day: string;
      traces: number;
      calls: number;
      cost_usd_micros: number;
    }[];
    const byUser = new Map<string, typeof usage>();
    for (const u of usage) {
      const l = byUser.get(u.user_ref) ?? [];
      l.push(u);
      byUser.set(u.user_ref, l);
    }
    // 강등 시 원가 비율(실측 토큰을 강등 모델 단가로 다시 계산)
    const ratio = s.downgrade_model ? await repriceRatio(db, ctx, s.id, s.downgrade_model, book) : null;
    for (const sub of subs) {
      const list = byUser.get(sub.user_ref) ?? [];
      const dailyCost = ctx.days.map((d) => list.find((x) => x.day === d)?.cost_usd_micros ?? 0);
      if (sub.fee_krw === 0) {
        freeUsers++;
        freeMicros += dailyCost.reduce((a, b) => a + b, 0);
        continue;
      }
      const subscribedDay = sub.started_at.startsWith(ctx.month) ? Number(sub.started_at.slice(8, 10)) : 0;
      const monthlyFee = sub.billing_period === 'annual' ? Math.round(sub.fee_krw / 12) : sub.fee_krw;
      const r = computeUserMargin(
        {
          userRef: sub.user_ref,
          plan: sub.plan_name,
          monthlyFeeKrw: monthlyFee,
          subscribedDay,
          dailyCostMicros: dailyCost,
          dailyCalls: ctx.days.map((d) => list.find((x) => x.day === d)?.calls ?? 0),
          dailyTraces: ctx.days.map((d) => list.find((x) => x.day === d)?.traces ?? 0),
          excluded: sub.whitelisted === 1,
        },
        { elapsedDays: ctx.elapsedDays, monthDays: ctx.monthDays, usdKrw: ctx.usdKrw },
      );
      const dc = ratio === null ? null : Math.round(r.projectedCostKrw * ratio);
      rows.push({
        ...r,
        service: s.slug,
        serviceName: s.name,
        shortId: sub.short_id,
        subscribedOn: sub.started_at,
        downgradeCostKrw: dc,
        downgradeMarginKrw: dc === null ? null : r.revenueKrw - dc,
      });
    }
  }
  const all = rows;
  const pending = all.filter((r) => r.state === 'pending');
  const deficitRows = all.filter((r) => r.state === 'deficit');
  const filtered =
    !filter.state || filter.state === 'all' ? all : all.filter((r) => r.state === filter.state);
  filtered.sort((a, b) => a.marginKrw - b.marginKrw);
  const freeProjectedMicros = Math.round((freeMicros * ctx.monthDays) / ctx.elapsedDays);
  return {
    rows: filtered,
    summary: {
      users: all.length,
      deficit: deficitRows.length,
      deficitLossKrw: deficitRows.reduce((a, r) => a + r.marginKrw, 0),
      watch: all.filter((r) => r.state === 'watch').length,
      pending: pending.length,
      pendingNew: pending.filter((r) => r.pendingReason === 'new_user').length,
      pendingSample: pending.filter((r) => r.pendingReason === 'sample').length,
      pendingNegative: pending.filter((r) => r.marginKrw < 0).length,
      normal: all.filter((r) => r.state === 'normal').length,
      recoverable: deficitRows.filter((r) => (r.downgradeMarginKrw ?? -1) >= 0).length,
      freeUsers,
      freeUsersCostKrw: microsToKrw(freeMicros, ctx.usdKrw),
      freeUsersProjectedKrw: microsToKrw(freeProjectedMicros, ctx.usdKrw),
    },
    histogram: histogram(
      all.map((r) => Math.max(-100, Math.min(100, r.marginPct ?? 0))),
      [-100, -80, -60, -40, -20, 0, 20, 40, 60, 80, 100],
    ),
  };
}

/** 실측 토큰을 다른 모델 단가로 다시 계산한 원가 비율(후보/현재) */
export async function repriceRatio(
  db: DB,
  ctx: Ctx,
  serviceId: string,
  targetModel: string,
  bookIn?: PriceBook,
): Promise<number | null> {
  const book = bookIn ?? (await loadPriceBook(db));
  const target = book.find(targetModel);
  if (!target) return null;
  const rows = (await db.all(
    `SELECT model, SUM(input_tokens) AS i, SUM(output_tokens) AS o, SUM(cached_input_tokens) AS c, SUM(cache_write_tokens) AS w
         FROM llm_calls WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ? GROUP BY model`,
    [ctx.tenantId, serviceId, ctx.from, ctx.to],
  )) as {
    model: string;
    i: number;
    o: number;
    c: number;
    w: number;
  }[];
  let cur = 0;
  let alt = 0;
  for (const r of rows) {
    const p = book.find(r.model);
    if (!p) continue;
    const u = { inputTokens: r.i, outputTokens: r.o, cachedInputTokens: r.c, cacheWriteTokens: r.w };
    cur += callCostMicros(u, p);
    alt += callCostMicros(u, target);
  }
  return cur === 0 ? null : alt / cur;
}

// ── 서비스 상세 ──────────────────────────────────────────────────
export interface ServiceDetail {
  service: ServiceSummary;
  unit: {
    traces: number;
    successTraces: number;
    avgKrw: number | null;
    p50Krw: number | null;
    p95Krw: number | null;
    perSuccessKrw: number | null;
    baseShapeKrw: number | null;
    smallSample: boolean;
    p95Reference: boolean;
  };
  steps: {
    step: string;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    costKrw: number;
    share: number;
    perTraceKrw: number;
    p95PerTraceKrw: number | null;
  }[];
  leak: {
    normalKrw: number;
    failedKrw: number;
    retryKrw: number;
    abortedKrw: number;
    totalKrw: number;
    retryRatePct: number;
    abortRatePct: number;
    failedRatePct: number;
  };
  modelMix: {
    model: string;
    label: string;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    costKrw: number;
    share: number;
  }[];
  trend: { day: string; unitKrw: number | null; traces: number; costKrw: number }[];
  distribution: { from: number; to: number; count: number }[];
  samples: {
    traceUid: string;
    startedAt: string;
    userShort: string | null;
    plan: string | null;
    status: string;
    calls: number;
    retries: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    costKrw: number;
  }[];
}

export async function getServiceDetail(db: DB, slug: string, ctxIn?: Ctx): Promise<ServiceDetail | null> {
  const ctx = ctxIn ?? (await getCtx(db));
  const summary = (await getServiceSummaries(db, ctx)).find((s) => s.slug === slug);
  if (!summary) return null;
  const book = await loadPriceBook(db);
  const k = (m: number) => (m * ctx.usdKrw) / 1e6;
  const traceCosts = (
    (await db.all(
      'SELECT cost_usd_micros AS c FROM traces WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ?',
      [ctx.tenantId, summary.id, ctx.from, ctx.to],
    )) as { c: number }[]
  ).map((r) => r.c);
  const u = unitCostSummary(traceCosts, summary.successTraces);

  const stepCalls = (await db.all(
    `SELECT trace_uid AS "traceUid", span_name AS step, MAX(model) AS model, SUM(input_tokens) AS "inputTokens", SUM(output_tokens) AS "outputTokens",
              SUM(cost_usd_micros) AS "costMicros", COUNT(*) AS n
         FROM llm_calls WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ?
        GROUP BY trace_uid, span_name`,
    [ctx.tenantId, summary.id, ctx.from, ctx.to],
  )) as {
    traceUid: string;
    step: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    costMicros: number;
    n: number;
  }[];
  // trace×step 단위로 묶은 행을 core.stepBreakdown에 넣는다(호출 수는 n으로 보정)
  const sb = stepBreakdown(
    stepCalls.map((r) => ({ ...r, status: 'ok' as CallStatus, isRetry: false, streamAborted: false })),
    summary.steps,
  );
  const callCounts = (await db.all(
    `SELECT span_name AS step, COUNT(*) AS calls, SUM(input_tokens) AS i, SUM(output_tokens) AS o FROM llm_calls
        WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ? GROUP BY span_name`,
    [ctx.tenantId, summary.id, ctx.from, ctx.to],
  )) as {
    step: string;
    calls: number;
    i: number;
    o: number;
  }[];

  const leakRows = (await db.all(
    `SELECT is_retry, stream_aborted, status, SUM(cost_usd_micros) AS "costMicros", COUNT(*) AS n FROM llm_calls
        WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ? GROUP BY is_retry, stream_aborted, status`,
    [ctx.tenantId, summary.id, ctx.from, ctx.to],
  )) as {
    is_retry: number;
    stream_aborted: number;
    status: CallStatus;
    costMicros: number;
    n: number;
  }[];
  const leak = leakBreakdown(
    leakRows.map((r) => ({
      costMicros: r.costMicros,
      isRetry: r.is_retry === 1,
      streamAborted: r.stream_aborted === 1,
      status: r.status,
    })),
  );
  const traceStats = (await db.get(
    `SELECT SUM(CASE WHEN retry_count > 0 THEN 1 ELSE 0 END) AS retried, SUM(stream_aborted) AS aborted, COUNT(*) AS n FROM traces
        WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ?`,
    [ctx.tenantId, summary.id, ctx.from, ctx.to],
  )) as { retried: number; aborted: number; n: number };

  const mix = (await db.all(
    `SELECT model, COUNT(*) AS calls, SUM(input_tokens) AS i, SUM(output_tokens) AS o, SUM(cost_usd_micros) AS c FROM llm_calls
        WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ? GROUP BY model ORDER BY c DESC`,
    [ctx.tenantId, summary.id, ctx.from, ctx.to],
  )) as {
    model: string;
    calls: number;
    i: number;
    o: number;
    c: number;
  }[];
  const mixTotal = mix.reduce((a, r) => a + r.c, 0);

  const trend = (await db.all(
    'SELECT day, traces, cost_usd_micros AS c FROM rollup_daily WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ? ORDER BY day',
    [ctx.tenantId, summary.id, ctx.from, ctx.to],
  )) as { day: string; traces: number; c: number }[];

  const samples = (await db.all(
    `SELECT t.trace_uid, t.started_at, t.plan_tier, t.status, t.call_count, t.retry_count, t.cost_usd_micros, s.short_id,
              (SELECT SUM(input_tokens) FROM llm_calls c WHERE c.tenant_id = t.tenant_id AND c.trace_uid = t.trace_uid) AS i,
              (SELECT SUM(output_tokens) FROM llm_calls c WHERE c.tenant_id = t.tenant_id AND c.trace_uid = t.trace_uid) AS o,
              (SELECT SUM(latency_ms) FROM llm_calls c WHERE c.tenant_id = t.tenant_id AND c.trace_uid = t.trace_uid) AS lat
         FROM traces t
         LEFT JOIN subscriptions s ON s.tenant_id = t.tenant_id AND s.service_id = t.service_id AND s.user_ref = t.user_ref
        WHERE t.tenant_id = ? AND t.service_id = ? AND t.day = ?
        ORDER BY t.started_at DESC LIMIT 20`,
    [ctx.tenantId, summary.id, ctx.to],
  )) as {
    trace_uid: string;
    started_at: string;
    plan_tier: string | null;
    status: string;
    call_count: number;
    retry_count: number;
    cost_usd_micros: number;
    short_id: string | null;
    i: number;
    o: number;
    lat: number;
  }[];

  // 기본형(재시도·중단 없는 1건) 원가 — §7.2 손검산 값
  const svcCanonical = CANONICAL[slug];
  const basePrice = book.find(summary.model);
  const baseShapeKrw =
    svcCanonical && basePrice
      ? k(callCostMicros({ inputTokens: svcCanonical.input, outputTokens: svcCanonical.output }, basePrice))
      : null;

  const p95 = u.p95Micros === null ? null : k(u.p95Micros);
  // 분포 구간: p1 ~ p99 범위를 12칸으로(아웃라이어는 마지막 칸에 모음)
  const lo = Math.floor(k(percentile(traceCosts, 1) ?? 0) * 0.9);
  const hi = Math.max(lo + 1, Math.ceil(k(percentile(traceCosts, 99.5) ?? 1) * 1.02));
  const step = (hi - lo) / 12;
  const edges = Array.from({ length: 13 }, (_, i) => Math.round((lo + i * step) * 10) / 10);
  return {
    service: summary,
    unit: {
      traces: u.traces,
      successTraces: u.successTraces,
      avgKrw: u.avgMicros === null ? null : k(u.avgMicros),
      p50Krw: u.p50Micros === null ? null : k(u.p50Micros),
      p95Krw: p95,
      perSuccessKrw: u.perSuccessMicros === null ? null : k(u.perSuccessMicros),
      baseShapeKrw,
      smallSample: u.smallSample,
      p95Reference: u.p95Reference,
    },
    steps: sb.map((r) => {
      const cc = callCounts.find((c) => c.step === r.step);
      return {
        step: r.step,
        calls: cc?.calls ?? r.calls,
        inputTokens: cc?.i ?? r.inputTokens,
        outputTokens: cc?.o ?? r.outputTokens,
        costKrw: microsToKrw(r.costMicros, ctx.usdKrw),
        share: r.share,
        perTraceKrw: u.traces ? k(r.costMicros / u.traces) : 0,
        p95PerTraceKrw: r.p95PerTraceMicros === null ? null : k(r.p95PerTraceMicros),
      };
    }),
    leak: {
      normalKrw: microsToKrw(leak.normal, ctx.usdKrw),
      failedKrw: microsToKrw(leak.failed, ctx.usdKrw),
      retryKrw: microsToKrw(leak.retry, ctx.usdKrw),
      abortedKrw: microsToKrw(leak.aborted, ctx.usdKrw),
      totalKrw: microsToKrw(leak.total, ctx.usdKrw),
      retryRatePct: traceStats.n ? (traceStats.retried / traceStats.n) * 100 : 0,
      abortRatePct: traceStats.n ? (traceStats.aborted / traceStats.n) * 100 : 0,
      failedRatePct: leak.total ? ((leak.failed + leak.aborted) / leak.total) * 100 : 0,
    },
    modelMix: mix.map((r) => ({
      model: r.model,
      label: book.label(r.model),
      calls: r.calls,
      inputTokens: r.i,
      outputTokens: r.o,
      costKrw: microsToKrw(r.c, ctx.usdKrw),
      share: mixTotal ? r.c / mixTotal : 0,
    })),
    trend: ctx.days.map((day) => {
      const t = trend.find((x) => x.day === day);
      return {
        day,
        traces: t?.traces ?? 0,
        costKrw: microsToKrw(t?.c ?? 0, ctx.usdKrw),
        unitKrw: t?.traces ? k(t.c / t.traces) : null,
      };
    }),
    distribution: histogramOf(traceCosts.map(k), edges),
    samples: samples.map((r) => ({
      traceUid: r.trace_uid,
      startedAt: r.started_at,
      userShort: r.short_id,
      plan: r.plan_tier,
      status: r.status,
      calls: r.call_count,
      retries: r.retry_count,
      inputTokens: r.i,
      outputTokens: r.o,
      latencyMs: r.lat,
      costKrw: k(r.cost_usd_micros),
    })),
  };
}

function histogramOf(values: number[], edges: number[]) {
  const first = edges[0] ?? 0;
  const last = edges.at(-1) ?? 0;
  return histogram(
    values.map((v) => Math.max(first, Math.min(v, last))),
    edges,
  );
}

/** 기본형 1건 토큰(§7.2) — 손검산 비교용 */
export const CANONICAL: Record<string, { input: number; output: number }> = {
  chatbot: { input: 5_000, output: 1_500 },
  resume: { input: 50_000, output: 16_000 },
  translate: { input: 40_000, output: 8_000 },
};

// ── 시뮬레이터 기준값 ────────────────────────────────────────────
export interface SimulatorBase {
  service: ServiceSummary;
  targetModel: string | null;
  targetLabel: string | null;
  targetPriceRatio: number | null;
  embeddingMicrosPerTrace: number;
  beforeMonthlyMicros: number;
  monthlyTraces: number;
  usdKrw: number;
  eval: {
    baseline: number;
    candidate: number;
    sampleSize: number;
    humanSampleSize: number;
    confidence: string;
    judgeCostKrw: number;
  } | null;
  users: UserMarginRow[];
  candidates: { model: string; label: string; ratio: number; quality: number | null }[];
}

export async function getSimulatorBase(db: DB, slug: string, ctxIn?: Ctx): Promise<SimulatorBase | null> {
  const ctx = ctxIn ?? (await getCtx(db));
  const svc = (await getServiceSummaries(db, ctx)).find((s) => s.slug === slug);
  if (!svc || svc.forecastMicros === null) return null;
  const book = await loadPriceBook(db);
  const target = svc.downgradeModel;
  const ratio = target ? await repriceRatio(db, ctx, svc.id, target, book) : null;
  const firstStep = svc.steps[0] ?? 'call';
  const emb = book.find('text-embedding-3-small');
  const firstIn = (await db.get(
    `SELECT SUM(input_tokens) AS i, COUNT(DISTINCT trace_uid) AS n FROM llm_calls
        WHERE tenant_id = ? AND service_id = ? AND span_name = ? AND is_retry = 0 AND day BETWEEN ? AND ?`,
    [ctx.tenantId, svc.id, firstStep, ctx.from, ctx.to],
  )) as { i: number; n: number };
  const avgFirstIn = firstIn.n ? Math.round(firstIn.i / firstIn.n) : 0;
  const ev = (await db.get(
    'SELECT * FROM eval_runs WHERE tenant_id = ? AND service_id = ? AND candidate_model = ? ORDER BY id DESC LIMIT 1',
    [ctx.tenantId, svc.id, target ?? ''],
  )) as
    | {
        score_baseline: number;
        score_candidate: number;
        sample_size: number;
        human_sample_size: number;
        confidence: string;
        judge_cost_krw: number;
      }
    | undefined;

  const candidateModels = book.all().filter((p) => p.model !== svc.model && p.outputMicro > 0);
  const scores = new Map(
    (
      (await db.all(
        'SELECT candidate_model, score_candidate FROM eval_runs WHERE tenant_id = ? AND service_id = ?',
        [ctx.tenantId, svc.id],
      )) as {
        candidate_model: string;
        score_candidate: number;
      }[]
    ).map((r) => [r.candidate_model, r.score_candidate]),
  );
  const candidates = (
    await Promise.all(
      candidateModels.map(async (p) => ({
        model: p.model,
        label: p.label,
        quality: scores.get(p.model) ?? null,
        ratio: (await repriceRatio(db, ctx, svc.id, p.model, book)) ?? 0,
      })),
    )
  )
    .filter((c) => c.ratio > 0)
    .sort((a, b) => a.ratio - b.ratio);

  const users = svc.kind === 'customer' ? (await getUserMargins(db, { service: slug }, ctx)).rows : [];
  return {
    service: svc,
    targetModel: target,
    targetLabel: target ? book.label(target) : null,
    targetPriceRatio: ratio,
    embeddingMicrosPerTrace: emb ? callCostMicros({ inputTokens: avgFirstIn, outputTokens: 0 }, emb) : 0,
    beforeMonthlyMicros: svc.forecastMicros,
    monthlyTraces: svc.monthlyTraces,
    usdKrw: ctx.usdKrw,
    eval: ev
      ? {
          baseline: ev.score_baseline,
          candidate: ev.score_candidate,
          sampleSize: ev.sample_size,
          humanSampleSize: ev.human_sample_size,
          confidence: ev.confidence,
          judgeCostKrw: ev.judge_cost_krw,
        }
      : null,
    users,
    candidates,
  };
}

// ── 예산 ─────────────────────────────────────────────────────────
export interface BudgetRow {
  scope: 'tenant' | 'service';
  name: string;
  slug: string | null;
  budgetKrw: number;
  spentKrw: number;
  forecastKrw: number | null;
  burnPct: number | null;
  level: BurnLevel;
  remainingDays: number;
}

export async function getBudgets(db: DB, ctxIn?: Ctx): Promise<BudgetRow[]> {
  const ctx = ctxIn ?? (await getCtx(db));
  const ov = await getOverview(db, ctx);
  const remainingDays = ctx.monthDays - ctx.elapsedDays;
  return [
    {
      scope: 'tenant',
      name: `전사 (${ctx.company})`,
      slug: null,
      budgetKrw: ov.kpi.budgetKrw,
      spentKrw: ov.kpi.costKrw,
      forecastKrw: ov.kpi.forecastKrw,
      burnPct: ov.kpi.projectedBurnPct,
      level: ov.kpi.burnLevel,
      remainingDays,
    },
    ...ov.services.map((s) => ({
      scope: 'service' as const,
      name: s.name,
      slug: s.slug,
      budgetKrw: s.budgetKrw ?? 0,
      spentKrw: s.monthCostKrw,
      forecastKrw: s.forecastKrw,
      burnPct: s.burnPct,
      level: s.burnLevel,
      remainingDays,
    })),
  ];
}

export { percentile };
