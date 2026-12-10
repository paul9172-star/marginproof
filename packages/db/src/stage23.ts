/**
 * 2·3단계 조회/저장 — PR 원가 감시 · 가드레일 규칙/이력 · 행동 ROI · 비용-품질 프론티어.
 * 계산은 @marginproof/core(엔진·ROI·프론티어)와 @marginproof/pr-bot(예측)만 쓴다.
 * SQL은 SQLite·PostgreSQL 공통 문법만 쓴다(boolean 합계는 CASE, 시각은 CURRENT_TIMESTAMP).
 */
import {
  computeRoi,
  type GuardEventKind,
  type GuardrailRule,
  type GuardrailRuleInput,
  GuardrailRuleInputSchema,
  microsToKrw,
  paretoFrontier,
  projectMicros,
  type RoiResult,
  runGuardrailSeries,
  sanitizeAcceptanceBatch,
} from '@marginproof/core';
import type { AnalyzeResult, Profile } from '@marginproof/pr-bot';
import type { DB } from './client';
import { type Ctx, getCtx, getServiceSummaries, loadPriceBook, repriceRatio } from './queries';

const cnt = (col: string, v: string) => `SUM(CASE WHEN ${col} = '${v}' THEN 1 ELSE 0 END)`;

// ── 실측 프로파일(PR 봇 보정용) ──────────────────────────────────
export async function getTraceProfile(db: DB, slug: string, ctxIn?: Ctx): Promise<Profile | null> {
  const ctx = ctxIn ?? (await getCtx(db));
  const svc = (await getServiceSummaries(db, ctx)).find((s) => s.slug === slug);
  if (!svc || svc.traces === 0) return null;
  const r = (await db.get(
    `SELECT SUM(CASE WHEN is_retry = 0 THEN 1 ELSE 0 END) AS calls,
            SUM(CASE WHEN is_retry = 1 THEN 1 ELSE 0 END) AS retries,
            SUM(CASE WHEN is_retry = 0 THEN input_tokens + cached_input_tokens ELSE 0 END) AS "inTok",
            SUM(CASE WHEN is_retry = 0 THEN cached_input_tokens ELSE 0 END) AS cached,
            SUM(CASE WHEN is_retry = 0 THEN output_tokens ELSE 0 END) AS "outTok"
       FROM llm_calls WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ?`,
    [ctx.tenantId, svc.id, ctx.from, ctx.to],
  )) as { calls: number; retries: number; inTok: number; cached: number; outTok: number };
  if (!r.calls) return null;
  return {
    service: slug,
    model: svc.model,
    avgInputTokens: Math.round(r.inTok / r.calls),
    avgOutputTokens: Math.round(r.outTok / r.calls),
    callsPerTrace: Math.round((r.calls / svc.traces) * 100) / 100,
    retryRate: Math.round((r.retries / r.calls) * 10_000) / 10_000,
    cachedShare: r.inTok ? Math.round((r.cached / r.inTok) * 10_000) / 10_000 : 0,
    monthlyTraces: svc.monthlyTraces,
    source: 'measured',
    sampleTraces: svc.traces,
  };
}

// ── PR 체크 ─────────────────────────────────────────────────────
export interface PrCheckRow {
  id: number;
  repo: string;
  prNumber: number;
  title: string | null;
  author: string | null;
  service: string;
  headSha: string | null;
  baseUnitKrw: number;
  headUnitKrw: number;
  deltaPct: number | null;
  monthlyDeltaKrw: number;
  confidence: number;
  gate: 'pass' | 'warn' | 'block' | 'override';
  wouldBlock: boolean;
  detections: { kind: string; file: string; line: number | null; detail: string; confidence: number }[];
  comment: string;
  mergedAt: string | null;
  actualUnitKrw: number | null;
  /** (예측 head − 실측) ÷ 실측 */
  errorPct: number | null;
  createdAt: string;
}

export async function savePrCheck(
  db: DB,
  r: AnalyzeResult,
  meta: {
    repo: string;
    prNumber: number;
    title?: string;
    author?: string;
    baseSha?: string;
    headSha?: string;
    createdAt?: string;
    mergedAt?: string | null;
    actualUnitKrw?: number | null;
  },
  ctxIn?: Ctx,
): Promise<number> {
  const ctx = ctxIn ?? (await getCtx(db));
  const p = r.prediction;
  const row = (await db.get(
    `INSERT INTO pr_checks(tenant_id, repo, pr_number, title, author, service, base_sha, head_sha, base_unit_krw, head_unit_krw, delta_pct,
       monthly_delta_krw, confidence, gate_result, would_block, detections, comment, merged_at, actual_unit_krw, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(repo, pr_number, head_sha) DO UPDATE SET
       base_unit_krw = excluded.base_unit_krw, head_unit_krw = excluded.head_unit_krw, delta_pct = excluded.delta_pct,
       monthly_delta_krw = excluded.monthly_delta_krw, confidence = excluded.confidence, gate_result = excluded.gate_result,
       would_block = excluded.would_block, detections = excluded.detections, comment = excluded.comment
     RETURNING id`,
    [
      ctx.tenantId,
      meta.repo,
      meta.prNumber,
      meta.title ?? null,
      meta.author ?? null,
      r.config.service,
      meta.baseSha ?? null,
      meta.headSha ?? `local-${Date.now()}`,
      p.base.unitKrw,
      p.head.unitKrw,
      p.deltaPct,
      p.monthlyDeltaKrw,
      p.confidence,
      r.gate.result,
      r.gate.wouldBlock ? 1 : 0,
      JSON.stringify(
        r.detections.map((d) => ({
          kind: d.kind,
          file: d.file,
          line: d.line,
          detail: d.detail,
          confidence: d.confidence,
        })),
      ),
      r.comment,
      meta.mergedAt ?? null,
      meta.actualUnitKrw ?? null,
      meta.createdAt ?? new Date().toISOString(),
    ],
  )) as { id: number };
  return Number(row.id);
}

export async function getPrChecks(
  db: DB,
  ctxIn?: Ctx,
): Promise<{
  rows: PrCheckRow[];
  calibration: { n: number; medianAbsErrorPct: number | null; p90AbsErrorPct: number | null };
}> {
  const ctx = ctxIn ?? (await getCtx(db));
  const raw = (await db.all('SELECT * FROM pr_checks WHERE tenant_id = ? ORDER BY created_at DESC, id DESC', [
    ctx.tenantId,
  ])) as {
    id: number;
    repo: string;
    pr_number: number;
    title: string | null;
    author: string | null;
    service: string;
    head_sha: string | null;
    base_unit_krw: number;
    head_unit_krw: number;
    delta_pct: number | null;
    monthly_delta_krw: number;
    confidence: number;
    gate_result: PrCheckRow['gate'];
    would_block: number;
    detections: string;
    comment: string;
    merged_at: string | null;
    actual_unit_krw: number | null;
    created_at: string;
  }[];
  const rows = raw.map((r) => ({
    id: Number(r.id),
    repo: r.repo,
    prNumber: r.pr_number,
    title: r.title,
    author: r.author,
    service: r.service,
    headSha: r.head_sha,
    baseUnitKrw: r.base_unit_krw,
    headUnitKrw: r.head_unit_krw,
    deltaPct: r.delta_pct,
    monthlyDeltaKrw: r.monthly_delta_krw,
    confidence: r.confidence,
    gate: r.gate_result,
    wouldBlock: r.would_block === 1,
    detections: JSON.parse(r.detections),
    comment: r.comment,
    mergedAt: r.merged_at,
    actualUnitKrw: r.actual_unit_krw,
    errorPct: r.actual_unit_krw ? ((r.head_unit_krw - r.actual_unit_krw) / r.actual_unit_krw) * 100 : null,
    createdAt: r.created_at,
  }));
  const errs = rows
    .filter((r) => r.errorPct !== null)
    .map((r) => Math.abs(r.errorPct!))
    .sort((a, b) => a - b);
  const q = (p: number) =>
    errs.length ? errs[Math.min(errs.length - 1, Math.ceil(p * errs.length) - 1)]! : null;
  return { rows, calibration: { n: errs.length, medianAbsErrorPct: q(0.5), p90AbsErrorPct: q(0.9) } };
}

// ── 가드레일 규칙·이력 ─────────────────────────────────────────
export interface GuardrailRuleRow extends GuardrailRuleInput {
  id: number;
  scopeName: string;
  updatedAt: string;
}

interface RuleDbRow {
  id: number;
  name: string;
  scope_type: 'tenant' | 'service';
  scope_id: string | null;
  alert_pct: number;
  downgrade_pct: number;
  hardcap_pct: number | null;
  hysteresis_pct: number;
  cooldown_hours: number;
  downgrade_map: string;
  user_downgrade: number;
  whitelist: string;
  notify: string;
  auto_downgrade: number;
  active: number;
  updated_at: string;
}

function toRule(r: RuleDbRow, names: Map<string, string>, company: string): GuardrailRuleRow {
  return {
    id: Number(r.id),
    name: r.name,
    scope_type: r.scope_type,
    scope_id: r.scope_id,
    scopeName:
      r.scope_type === 'tenant' ? `전사 (${company})` : (names.get(r.scope_id ?? '') ?? r.scope_id ?? ''),
    alert_pct: r.alert_pct,
    downgrade_pct: r.downgrade_pct,
    hardcap_pct: r.hardcap_pct,
    hysteresis_pct: r.hysteresis_pct,
    cooldown_hours: r.cooldown_hours,
    downgrade_map: JSON.parse(r.downgrade_map),
    user_downgrade: r.user_downgrade === 1,
    whitelist: JSON.parse(r.whitelist),
    notify: JSON.parse(r.notify),
    auto_downgrade: r.auto_downgrade === 1,
    active: r.active === 1,
    updatedAt: String(r.updated_at),
  };
}

async function serviceNames(db: DB, ctx: Ctx): Promise<Map<string, string>> {
  const rows = (await db.all('SELECT id, name FROM services WHERE tenant_id = ?', [ctx.tenantId])) as {
    id: string;
    name: string;
  }[];
  return new Map(rows.map((s) => [s.id, s.name]));
}

export async function getGuardrailRules(db: DB, ctxIn?: Ctx): Promise<GuardrailRuleRow[]> {
  const ctx = ctxIn ?? (await getCtx(db));
  const names = await serviceNames(db, ctx);
  const rows = (await db.all(
    'SELECT * FROM guardrail_rules WHERE tenant_id = ? ORDER BY scope_type DESC, id',
    [ctx.tenantId],
  )) as RuleDbRow[];
  return rows.map((r) => toRule(r, names, ctx.company));
}

export async function saveGuardrailRule(
  db: DB,
  input: unknown,
  id: number | null,
  actor = 'local-admin',
  ctxIn?: Ctx,
): Promise<{ ok: true; id: number } | { ok: false; errors: string[]; notFound?: true }> {
  const ctx = ctxIn ?? (await getCtx(db));
  if (id !== null && !(Number.isSafeInteger(id) && id > 0))
    return { ok: false, errors: ['id는 양의 정수여야 합니다'] };
  const parsed = GuardrailRuleInputSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const r = parsed.data;
  const vals = [
    r.name,
    r.scope_type,
    r.scope_type === 'tenant' ? null : (r.scope_id ?? null),
    r.alert_pct,
    r.downgrade_pct,
    r.hardcap_pct,
    r.hysteresis_pct,
    r.cooldown_hours,
    JSON.stringify(r.downgrade_map),
    r.user_downgrade ? 1 : 0,
    JSON.stringify(r.whitelist),
    JSON.stringify(r.notify),
    r.auto_downgrade ? 1 : 0,
    r.active ? 1 : 0,
  ];
  let ruleId: number;
  if (id === null) {
    ruleId = await db.insertId(
      `INSERT INTO guardrail_rules(name, scope_type, scope_id, alert_pct, downgrade_pct, hardcap_pct, hysteresis_pct, cooldown_hours, downgrade_map,
         user_downgrade, whitelist, notify, auto_downgrade, active, tenant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...vals, ctx.tenantId],
    );
  } else {
    const info = await db.run(
      `UPDATE guardrail_rules SET name = ?, scope_type = ?, scope_id = ?, alert_pct = ?, downgrade_pct = ?, hardcap_pct = ?, hysteresis_pct = ?,
         cooldown_hours = ?, downgrade_map = ?, user_downgrade = ?, whitelist = ?, notify = ?, auto_downgrade = ?, active = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND tenant_id = ?`,
      [...vals, id, ctx.tenantId],
    );
    if (info.changes === 0) return { ok: false, errors: ['규칙을 찾을 수 없습니다'], notFound: true };
    ruleId = id;
  }
  await db.run('INSERT INTO audit_logs(tenant_id, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)', [
    ctx.tenantId,
    actor,
    id === null ? 'guardrail.create' : 'guardrail.update',
    `guardrail_rules:${ruleId}`,
    JSON.stringify(r),
  ]);
  return { ok: true, id: ruleId };
}

/** 스코프의 일별 "예상 소진율" 시리즈(그날까지 누적으로 월말 예상) */
export async function burnSeries(
  db: DB,
  scope: { type: 'tenant' | 'service'; id: string | null },
  ctxIn?: Ctx,
): Promise<{ day: string; atMs: number; burnPct: number | null }[]> {
  const ctx = ctxIn ?? (await getCtx(db));
  const budget = (
    scope.type === 'tenant'
      ? await db.get("SELECT amount_krw FROM budget_rules WHERE tenant_id = ? AND scope_type = 'tenant'", [
          ctx.tenantId,
        ])
      : await db.get(
          "SELECT amount_krw FROM budget_rules WHERE tenant_id = ? AND scope_type = 'service' AND scope_id = ?",
          [ctx.tenantId, scope.id],
        )
  ) as { amount_krw: number } | undefined;
  if (!budget) return [];
  const rows = (
    scope.type === 'service'
      ? await db.all(
          'SELECT day, SUM(cost_usd_micros) AS m FROM rollup_daily WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day',
          [ctx.tenantId, scope.id, ctx.from, ctx.to],
        )
      : await db.all(
          'SELECT day, SUM(cost_usd_micros) AS m FROM rollup_daily WHERE tenant_id = ? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day',
          [ctx.tenantId, ctx.from, ctx.to],
        )
  ) as { day: string; m: number }[];
  let cum = 0;
  return ctx.days.map((day, i) => {
    cum += rows.find((r) => r.day === day)?.m ?? 0;
    const d = i + 1;
    // 경과 3일 이상부터 예측(§4.11)
    const burn =
      d < 3
        ? null
        : (microsToKrw(projectMicros(cum, d, ctx.monthDays), ctx.usdKrw) / budget.amount_krw) * 100;
    return { day, atMs: Date.parse(`${day}T23:00:00+09:00`), burnPct: burn };
  });
}

export function ruleToEngine(
  r: Pick<
    GuardrailRuleInput,
    'alert_pct' | 'downgrade_pct' | 'hardcap_pct' | 'hysteresis_pct' | 'cooldown_hours'
  >,
): GuardrailRule {
  return {
    alertPct: r.alert_pct,
    downgradePct: r.downgrade_pct,
    hardcapPct: r.hardcap_pct,
    hysteresisPct: r.hysteresis_pct,
    cooldownHours: r.cooldown_hours,
  };
}

export type GuardrailPreview =
  | { ok: false; errors: string[] }
  | {
      ok: true;
      series: { day: string; burnPct: number | null }[];
      events: { day: string; kind: GuardEventKind; burnPct: number }[];
      suppressed: number;
      finalLevel: string;
    };

/** 규칙 편집기 미리보기: 이 규칙이었다면 이번 달 언제 무엇이 발동했을지 */
export async function previewGuardrail(db: DB, input: unknown, ctxIn?: Ctx): Promise<GuardrailPreview> {
  const ctx = ctxIn ?? (await getCtx(db));
  const parsed = GuardrailRuleInputSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const r = parsed.data;
  const series = await burnSeries(
    db,
    { type: r.scope_type, id: r.scope_type === 'tenant' ? null : (r.scope_id ?? null) },
    ctx,
  );
  const run = runGuardrailSeries(ruleToEngine(r), series);
  return {
    ok: true,
    series: series.map((s) => ({ day: s.day, burnPct: s.burnPct })),
    events: run.events.map((e) => ({ day: series[e.index]!.day, kind: e.kind, burnPct: e.burnPct })),
    suppressed: run.suppressed,
    finalLevel: run.final.level,
  };
}

export interface GuardrailEventRow {
  id: number;
  day: string;
  firedAt: string;
  kind: GuardEventKind | 'manual_release';
  scopeName: string;
  burnPct: number | null;
  observeOnly: boolean;
  detail: Record<string, unknown>;
  actor: string;
}

export async function getGuardrailEvents(db: DB, ctxIn?: Ctx): Promise<GuardrailEventRow[]> {
  const ctx = ctxIn ?? (await getCtx(db));
  const names = await serviceNames(db, ctx);
  const rows = (await db.all(
    'SELECT * FROM guardrail_events WHERE tenant_id = ? ORDER BY fired_at DESC, id DESC',
    [ctx.tenantId],
  )) as {
    id: number;
    day: string;
    fired_at: string;
    kind: GuardrailEventRow['kind'];
    scope_type: string;
    scope_id: string | null;
    burn_pct: number | null;
    observe_only: number;
    detail: string;
    actor: string;
  }[];
  return rows.map((e) => ({
    id: Number(e.id),
    day: e.day,
    firedAt: String(e.fired_at),
    kind: e.kind,
    scopeName: e.scope_type === 'tenant' ? '전사' : (names.get(e.scope_id ?? '') ?? e.scope_id ?? ''),
    burnPct: e.burn_pct,
    observeOnly: e.observe_only === 1,
    detail: JSON.parse(e.detail),
    actor: e.actor,
  }));
}

/** 규칙 전체를 이번 달 시리즈로 다시 돌려 발동 이력을 재구성(시드·규칙 저장 후) */
export async function rebuildGuardrailEvents(db: DB, ctxIn?: Ctx): Promise<number> {
  const ctx = ctxIn ?? (await getCtx(db));
  return db.tx(async (t) => {
    await t.run("DELETE FROM guardrail_events WHERE tenant_id = ? AND actor = 'system'", [ctx.tenantId]);
    const rows: unknown[][] = [];
    for (const r of (await getGuardrailRules(t, ctx)).filter((x) => x.active)) {
      const series = await burnSeries(t, { type: r.scope_type, id: r.scope_id ?? null }, ctx);
      const run = runGuardrailSeries(ruleToEngine(r), series);
      for (const e of run.events) {
        const s = series[e.index]!;
        const detail =
          e.kind === 'downgrade' || e.kind === 'hardcap'
            ? {
                action: e.kind === 'downgrade' ? '라우팅 변경안 생성 + 설정 발급' : 'hardcap 이벤트 발행',
                map: r.downgrade_map,
                notify: r.notify,
              }
            : { action: e.kind === 'alert' ? '알림 발송' : '정상 복귀', notify: r.notify };
        rows.push([
          ctx.tenantId,
          r.id,
          new Date(s.atMs).toISOString(),
          s.day,
          e.kind,
          r.scope_type,
          r.scope_id ?? null,
          e.burnPct,
          r.auto_downgrade ? 0 : 1,
          JSON.stringify(detail),
          'system',
        ]);
      }
    }
    await t.insertMany(
      'guardrail_events',
      [
        'tenant_id',
        'rule_id',
        'fired_at',
        'day',
        'kind',
        'scope_type',
        'scope_id',
        'burn_pct',
        'observe_only',
        'detail',
        'actor',
      ],
      rows,
    );
    return rows.length;
  });
}

// ── 행동 기반 ROI ───────────────────────────────────────────────
export interface RoiView extends RoiResult {
  service: string;
  stdMinutes: number | null;
  hourlyKrw: number | null;
  aiCostKrw: number;
  daily: { day: string; accept: number; edit: number; reject: number }[];
  avgHandledSec: number | null;
}

export async function getRoi(db: DB, slug: string, ctxIn?: Ctx): Promise<RoiView | null> {
  const ctx = ctxIn ?? (await getCtx(db));
  const svc = (await getServiceSummaries(db, ctx)).find((s) => s.slug === slug);
  if (!svc) return null;
  const a = (await db.get(
    `SELECT ${cnt('action', 'accept')} AS a, ${cnt('action', 'edit')} AS e, ${cnt('action', 'reject')} AS r,
            SUM(CASE WHEN action = 'edit' THEN COALESCE(edit_ratio, 0) ELSE 0 END) AS er, AVG(handled_ms) AS hm
       FROM acceptance_events WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ?`,
    [ctx.tenantId, svc.id, ctx.from, ctx.to],
  )) as { a: number | null; e: number | null; r: number | null; er: number | null; hm: number | null };
  const daily = (await db.all(
    `SELECT day, ${cnt('action', 'accept')} AS a, ${cnt('action', 'edit')} AS e, ${cnt('action', 'reject')} AS r FROM acceptance_events
      WHERE tenant_id = ? AND service_id = ? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day`,
    [ctx.tenantId, svc.id, ctx.from, ctx.to],
  )) as { day: string; a: number; e: number; r: number }[];
  const st = (await db.get('SELECT std_minutes, hourly_krw FROM service_settings WHERE service_id = ?', [
    svc.id,
  ])) as { std_minutes: number | null; hourly_krw: number | null } | undefined;
  const roi = computeRoi({
    accept: a.a ?? 0,
    edit: a.e ?? 0,
    reject: a.r ?? 0,
    editRatioSum: a.er ?? 0,
    stdMinutes: st?.std_minutes ?? null,
    hourlyKrw: st?.hourly_krw ?? null,
    aiCostKrw: svc.monthCostKrw,
  });
  return {
    ...roi,
    service: slug,
    stdMinutes: st?.std_minutes ?? null,
    hourlyKrw: st?.hourly_krw ?? null,
    aiCostKrw: svc.monthCostKrw,
    daily: daily.map((d) => ({ day: d.day, accept: d.a, edit: d.e, reject: d.r })),
    avgHandledSec: a.hm === null ? null : a.hm / 1000,
  };
}

export async function saveServiceSettings(
  db: DB,
  slug: string,
  input: { stdMinutes: number | null; hourlyKrw: number | null },
  ctxIn?: Ctx,
): Promise<boolean> {
  const ctx = ctxIn ?? (await getCtx(db));
  const svc = (await db.get('SELECT id FROM services WHERE tenant_id = ? AND slug = ?', [
    ctx.tenantId,
    slug,
  ])) as { id: string } | undefined;
  if (!svc) return false;
  const okNum = (v: number | null, max: number) => v === null || (Number.isFinite(v) && v >= 0 && v <= max);
  if (!okNum(input.stdMinutes, 24 * 60) || !okNum(input.hourlyKrw, 10_000_000)) return false;
  await db.run(
    `INSERT INTO service_settings(service_id, std_minutes, hourly_krw) VALUES (?, ?, ?)
     ON CONFLICT(service_id) DO UPDATE SET std_minutes = excluded.std_minutes, hourly_krw = excluded.hourly_krw, updated_at = CURRENT_TIMESTAMP`,
    [svc.id, input.stdMinutes, input.hourlyKrw === null ? null : Math.round(input.hourlyKrw)],
  );
  await db.run('INSERT INTO audit_logs(tenant_id, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)', [
    ctx.tenantId,
    'local-admin',
    'service.roi_settings',
    slug,
    JSON.stringify(input),
  ]);
  return true;
}

export async function insertAcceptance(
  db: DB,
  body: unknown,
  tenantId?: string,
): Promise<{
  accepted: number;
  rejected: { index: number; errors: string[] }[];
  dropped: string[];
  unknownServices: string[];
}> {
  const ctx = await getCtx(db);
  const t = tenantId ?? ctx.tenantId;
  const b = sanitizeAcceptanceBatch(body);
  const svcIds = new Map(
    (
      (await db.all('SELECT id, slug FROM services WHERE tenant_id = ?', [t])) as {
        id: string;
        slug: string;
      }[]
    ).map((s) => [s.slug, s.id]),
  );
  const unknown = new Set<string>();
  const rows: unknown[][] = [];
  for (const e of b.accepted) {
    const sid = svcIds.get(e.service);
    if (!sid) {
      unknown.add(e.service);
      continue;
    }
    const at = (e.occurred_at ?? new Date()).toISOString();
    rows.push([
      t,
      sid,
      e.trace_id ?? null,
      e.user_ref ?? null,
      e.output_ref ?? null,
      e.action,
      e.edit_ratio ?? null,
      e.handled_ms ?? null,
      at.slice(0, 10),
      at,
    ]);
  }
  await db.insertMany(
    'acceptance_events',
    [
      'tenant_id',
      'service_id',
      'trace_uid',
      'user_ref',
      'output_ref',
      'action',
      'edit_ratio',
      'handled_ms',
      'day',
      'occurred_at',
    ],
    rows,
  );
  return { accepted: rows.length, rejected: b.rejected, dropped: b.dropped, unknownServices: [...unknown] };
}

// ── 비용-품질 프론티어 ─────────────────────────────────────────
export interface FrontierView {
  service: string;
  baseline: string;
  points: {
    model: string;
    label: string;
    quality: number;
    unitKrw: number;
    isBaseline: boolean;
    onFrontier: boolean;
    dominatedBy: string | null;
    sampleSize: number;
    confidence: string;
  }[];
}

export async function getFrontier(db: DB, slug: string, ctxIn?: Ctx): Promise<FrontierView | null> {
  const ctx = ctxIn ?? (await getCtx(db));
  const svc = (await getServiceSummaries(db, ctx)).find((s) => s.slug === slug);
  if (!svc || svc.unitCostKrw === null) return null;
  const unit = svc.unitCostKrw;
  const book = await loadPriceBook(db);
  const evals = (await db.all(
    'SELECT baseline_model, candidate_model, score_baseline, score_candidate, sample_size, confidence FROM eval_runs WHERE tenant_id = ? AND service_id = ? ORDER BY id',
    [ctx.tenantId, svc.id],
  )) as {
    baseline_model: string;
    candidate_model: string;
    score_baseline: number;
    score_candidate: number;
    sample_size: number;
    confidence: string;
  }[];
  if (evals.length === 0) return null;
  const base = evals[0]!;
  const candidates = await Promise.all(
    evals.map(async (e) => ({
      id: e.candidate_model,
      quality: e.score_candidate,
      unitCost: unit * ((await repriceRatio(db, ctx, svc.id, e.candidate_model, book)) ?? Number.NaN),
      sampleSize: e.sample_size,
      confidence: e.confidence,
    })),
  );
  const raw = [
    {
      id: svc.model,
      quality: base.score_baseline,
      unitCost: unit,
      sampleSize: base.sample_size,
      confidence: 'baseline',
    },
    ...candidates,
  ].filter((p) => Number.isFinite(p.unitCost));
  const fr = paretoFrontier(raw);
  const dom = new Map(fr.dominated.map((d) => [d.id, d.dominatedBy]));
  return {
    service: slug,
    baseline: svc.model,
    points: raw.map((p) => ({
      model: p.id,
      label: book.label(p.id),
      quality: p.quality,
      unitKrw: p.unitCost,
      isBaseline: p.id === svc.model,
      onFrontier: !dom.has(p.id),
      dominatedBy: dom.get(p.id) ?? null,
      sampleSize: p.sampleSize,
      confidence: p.confidence,
    })),
  };
}

export type { Ctx };
