/**
 * 내 워크스페이스(실데이터) — 데모(하루마켓)와 같은 스키마·같은 조회 코드를 쓰고, 테넌트 id만 다르다.
 *
 *  - 서비스·예산·구독 매출 등록
 *  - 수집 API 키(원문은 발급 때 한 번만, 저장은 sha256 해시)
 *  - 단가표: 공통 기본표 위에 워크스페이스가 고친 모델만 덮어쓴다 + 비용 재계산
 *  - CSV 사용량 저장(합계 행은 요청 수만큼 업무로 나눠 저장 → 업무 1건 원가가 정확) · 되돌리기
 *  - 집계(rollup) 갱신은 테넌트·기간 범위로만
 */
import { createHash, randomBytes } from 'node:crypto';
import { callCostMicros, normalizeModel, PRICE_SEED, type UsageRecord } from '@marginproof/core';
import { z } from 'zod';
import type { DB } from './client';
import { ensurePricePrecision } from './migrations';
import { kstDay, kstToday, loadPriceBook } from './queries';

export const WORKSPACE_TENANT = 'workspace';
/** CSV 한 번에 저장할 수 있는 최대 업무 수(합계 행을 나눈 뒤 기준) */
export const MAX_IMPORT_TASKS = 500_000;

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * DB 시각 → 한국 시간 'YYYY-MM-DD HH:MM'. SQLite의 datetime('now')는 시간대 없는 UTC,
 * PostgreSQL은 타입 파서가 이미 '+09:00' ISO로 준다.
 */
export function kstStamp(v: unknown): string {
  const s = String(v);
  const hasZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s);
  const d = new Date(hasZone ? s : `${s.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return s;
  const k = new Date(d.getTime() + 9 * 3600_000).toISOString();
  return `${k.slice(0, 10)} ${k.slice(11, 16)}`;
}

/** 화면 표시용 짧은 유저 ID(데모와 같은 규칙) */
export function shortIdOf(ref: string): string {
  return String((Number.parseInt(ref.slice(0, 6), 16) % 9000) + 1000);
}

/** 서비스 이름 → slug. 영문·숫자가 없으면(한글 이름 등) 해시로 */
export function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || `svc-${createHash('sha256').update(name).digest('hex').slice(0, 6)}`;
}

export function serviceId(tenantId: string, slug: string): string {
  return `${tenantId}:${slug}`;
}

function providerOfModel(model: string): string {
  if (/^claude/.test(model)) return 'anthropic';
  if (/^gemini/.test(model)) return 'google';
  if (/^(gpt|o\d|text-embedding|chatgpt)/.test(model)) return 'openai';
  return 'other';
}

// ── 워크스페이스 ─────────────────────────────────────────────────
export interface WorkspaceInfo {
  id: string;
  name: string;
  usdKrw: number;
  /** 'auto' = 오늘이 속한 달 */
  month: string;
  services: number;
  subscriptions: number;
  calls: number;
  activeKeys: number;
  /** 데이터가 있는 달(최근순) — 기준 월 선택용 */
  months: string[];
}

export async function getWorkspace(db: DB, tenantId = WORKSPACE_TENANT): Promise<WorkspaceInfo | null> {
  const t = (await db.get('SELECT id, name, usd_krw FROM tenants WHERE id = ?', [tenantId])) as
    | { id: string; name: string; usd_krw: number }
    | undefined;
  if (!t) return null;
  const n = async (q: string) => Number(((await db.get(q, [tenantId])) as { n: number } | undefined)?.n ?? 0);
  const month =
    (
      (await db.get('SELECT value FROM meta WHERE key = ?', [`ws_month:${tenantId}`])) as
        | { value: string }
        | undefined
    )?.value ?? 'auto';
  const months = (
    (await db.all(
      'SELECT DISTINCT SUBSTR(CAST(day AS TEXT), 1, 7) AS m FROM rollup_daily WHERE tenant_id = ? ORDER BY m DESC',
      [tenantId],
    )) as { m: string }[]
  ).map((r) => r.m);
  return {
    id: t.id,
    name: t.name,
    usdKrw: Number(t.usd_krw),
    month,
    services: await n('SELECT COUNT(*) AS n FROM services WHERE tenant_id = ?'),
    subscriptions: await n(
      "SELECT COUNT(*) AS n FROM subscriptions WHERE tenant_id = ? AND status <> 'canceled'",
    ),
    calls: await n('SELECT COUNT(*) AS n FROM llm_calls WHERE tenant_id = ?'),
    activeKeys: await n('SELECT COUNT(*) AS n FROM api_keys WHERE tenant_id = ? AND revoked_at IS NULL'),
    months,
  };
}

export const WorkspaceInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  usdKrw: z.number().min(100).max(10_000),
});

/** 「내 데이터로 시작」 — 테넌트 행을 만들고, 공통 단가표가 비어 있으면 기본값으로 채운다 */
export async function createWorkspace(
  db: DB,
  input: { name?: string; usdKrw?: number } = {},
  tenantId = WORKSPACE_TENANT,
): Promise<WorkspaceInfo> {
  const v = WorkspaceInputSchema.parse({
    name: input.name ?? '내 워크스페이스',
    usdKrw: input.usdKrw ?? 1380,
  });
  await ensurePricePrecision(db);
  await db.tx(async (t) => {
    const exists = await t.get('SELECT id FROM tenants WHERE id = ?', [tenantId]);
    if (!exists)
      await t.run('INSERT INTO tenants(id, name, plan, usd_krw) VALUES (?, ?, ?, ?)', [
        tenantId,
        v.name,
        'free',
        v.usdKrw,
      ]);
    const priced = Number(
      ((await t.get("SELECT COUNT(*) AS n FROM model_pricing WHERE tenant_id = ''")) as { n: number }).n,
    );
    if (priced === 0) {
      await t.insertMany(
        'model_pricing',
        [
          'tenant_id',
          'provider',
          'model',
          'label',
          'effective_from',
          'input_milli',
          'output_milli',
          'cached_input_milli',
          'cache_write_milli',
          'input_micro',
          'output_micro',
          'cached_input_micro',
          'cache_write_micro',
          'source_note',
        ],
        PRICE_SEED.map((p) => [
          '',
          p.provider,
          p.model,
          p.label,
          p.effectiveFrom,
          Math.round(p.inputMicro / 1000),
          Math.round(p.outputMicro / 1000),
          p.cachedInputMicro === undefined ? null : Math.round(p.cachedInputMicro / 1000),
          p.cacheWriteMicro === undefined ? null : Math.round(p.cacheWriteMicro / 1000),
          p.inputMicro,
          p.outputMicro,
          p.cachedInputMicro ?? null,
          p.cacheWriteMicro ?? null,
          p.sourceNote ?? null,
        ]),
      );
    }
    await audit(t, tenantId, 'workspace.create', tenantId, { name: v.name });
  });
  return (await getWorkspace(db, tenantId))!;
}

export async function updateWorkspace(
  db: DB,
  tenantId: string,
  input: { name?: string; usdKrw?: number; month?: string },
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const p = z
    .object({
      name: z.string().trim().min(1).max(60).optional(),
      usdKrw: z.number().min(100).max(10_000).optional(),
      month: z
        .string()
        .regex(/^(auto|\d{4}-\d{2})$/, '기준 월은 auto 또는 YYYY-MM')
        .optional(),
    })
    .safeParse(input);
  if (!p.success)
    return { ok: false, errors: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const v = p.data;
  if (v.month && v.month !== 'auto' && v.month > kstToday().slice(0, 7))
    return { ok: false, errors: ['month: 미래 달은 고를 수 없습니다'] };
  await db.tx(async (t) => {
    if (v.name !== undefined) await t.run('UPDATE tenants SET name = ? WHERE id = ?', [v.name, tenantId]);
    if (v.usdKrw !== undefined)
      await t.run('UPDATE tenants SET usd_krw = ? WHERE id = ?', [v.usdKrw, tenantId]);
    if (v.month !== undefined) {
      const key = `ws_month:${tenantId}`;
      await t.run('DELETE FROM meta WHERE key = ?', [key]);
      if (v.month !== 'auto') await t.run('INSERT INTO meta(key, value) VALUES (?, ?)', [key, v.month]);
    }
    await audit(t, tenantId, 'workspace.update', tenantId, v);
  });
  return { ok: true };
}

// ── 서비스·예산 ──────────────────────────────────────────────────
export const ServiceInputSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(
      /^[a-z0-9][a-z0-9-]{0,39}$/,
      '영문 소문자·숫자·하이픈 40자 이내(SDK의 service 값과 같아야 합니다)',
    ),
  name: z.string().trim().min(1).max(60),
  kind: z.enum(['customer', 'internal']).default('customer'),
  primaryModel: z.string().trim().min(1).max(80),
  downgradeModel: z.string().trim().max(80).nullable().optional(),
  ownerTeam: z.string().trim().max(60).nullable().optional(),
  steps: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  /** 월 예산(원). null이면 예산 없음 */
  budgetKrw: z.number().int().min(0).max(100_000_000_000).nullable().optional(),
});
export type ServiceInput = z.input<typeof ServiceInputSchema>;

export interface WorkspaceService {
  id: string;
  slug: string;
  name: string;
  kind: 'customer' | 'internal';
  provider: string;
  primaryModel: string;
  downgradeModel: string | null;
  ownerTeam: string | null;
  steps: string[];
  budgetKrw: number | null;
  autoCreated: boolean;
}

export async function listWorkspaceServices(db: DB, tenantId: string): Promise<WorkspaceService[]> {
  const rows = (await db.all(
    `SELECT s.*, b.amount_krw FROM services s
       LEFT JOIN budget_rules b ON b.tenant_id = s.tenant_id AND b.scope_type = 'service' AND b.scope_id = s.id
      WHERE s.tenant_id = ? ORDER BY s.sort_order, s.slug`,
    [tenantId],
  )) as {
    id: string;
    slug: string;
    name: string;
    kind: 'customer' | 'internal';
    provider: string;
    primary_model: string;
    downgrade_model: string | null;
    owner_team: string | null;
    steps: string;
    default_plan: string | null;
    amount_krw: number | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    kind: r.kind,
    provider: r.provider,
    primaryModel: r.primary_model,
    downgradeModel: r.downgrade_model,
    ownerTeam: r.owner_team,
    steps: JSON.parse(r.steps || '[]') as string[],
    budgetKrw: r.amount_krw === null ? null : Number(r.amount_krw),
    autoCreated: r.default_plan === '__auto__',
  }));
}

export async function upsertService(
  db: DB,
  tenantId: string,
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; errors: string[] }> {
  const p = ServiceInputSchema.safeParse(input);
  if (!p.success)
    return { ok: false, errors: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const v = p.data;
  const id = serviceId(tenantId, v.slug);
  const model = normalizeModel(v.primaryModel);
  // 경량 모델은 시뮬레이터·가드레일에서 비용 비율로 쓰이므로 단가가 있어야 한다
  if (v.downgradeModel) {
    const book = await loadPriceBook(db, tenantId);
    if (!book.find(normalizeModel(v.downgradeModel), kstToday()))
      return {
        ok: false,
        errors: [
          `downgradeModel: "${v.downgradeModel}"의 단가가 단가표에 없습니다 — 설정 → 단가표에서 먼저 추가하세요`,
        ],
      };
  }
  await db.tx(async (t) => {
    const order = Number(
      (
        (await t.get('SELECT COALESCE(MAX(sort_order), 0) AS n FROM services WHERE tenant_id = ?', [
          tenantId,
        ])) as { n: number }
      ).n,
    );
    await t.run(
      `INSERT INTO services(id, tenant_id, slug, name, kind, provider, primary_model, downgrade_model, owner_team, steps, default_plan, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, provider = excluded.provider,
         primary_model = excluded.primary_model, downgrade_model = excluded.downgrade_model, owner_team = excluded.owner_team,
         steps = excluded.steps, default_plan = NULL`,
      [
        id,
        tenantId,
        v.slug,
        v.name,
        v.kind,
        providerOfModel(model),
        model,
        v.downgradeModel ? normalizeModel(v.downgradeModel) : null,
        v.ownerTeam ?? null,
        JSON.stringify(v.steps),
        order + 1,
      ],
    );
    if (v.budgetKrw !== undefined) await setBudget(t, tenantId, 'service', id, v.budgetKrw);
    await audit(t, tenantId, 'service.upsert', id, { name: v.name });
  });
  return { ok: true, id };
}

/** 회사 전체 월 예산(원). null이면 지움 */
export async function setTenantBudget(db: DB, tenantId: string, amountKrw: number | null): Promise<void> {
  await db.tx(async (t) => {
    await setBudget(t, tenantId, 'tenant', null, amountKrw);
    await audit(t, tenantId, 'budget.tenant', tenantId, { amountKrw });
  });
}

async function setBudget(
  t: DB,
  tenantId: string,
  scope: 'tenant' | 'service',
  scopeId: string | null,
  amount: number | null,
) {
  if (scope === 'tenant')
    await t.run("DELETE FROM budget_rules WHERE tenant_id = ? AND scope_type = 'tenant'", [tenantId]);
  else
    await t.run("DELETE FROM budget_rules WHERE tenant_id = ? AND scope_type = 'service' AND scope_id = ?", [
      tenantId,
      scopeId,
    ]);
  if (amount !== null)
    await t.run(
      'INSERT INTO budget_rules(tenant_id, scope_type, scope_id, amount_krw, effective_from) VALUES (?, ?, ?, ?, ?)',
      [tenantId, scope, scopeId, amount, `${kstToday().slice(0, 7)}-01`],
    );
}

/** 수집·CSV에서 처음 보는 서비스는 자동으로 만든다(이름 = slug, 나중에 설정에서 고침) */
export async function ensureService(t: DB, tenantId: string, slug: string, model: string): Promise<string> {
  const id = serviceId(tenantId, slug);
  const found = await t.get('SELECT id FROM services WHERE id = ?', [id]);
  if (found) return id;
  const order = Number(
    (
      (await t.get('SELECT COALESCE(MAX(sort_order), 0) AS n FROM services WHERE tenant_id = ?', [
        tenantId,
      ])) as { n: number }
    ).n,
  );
  await t.run(
    `INSERT INTO services(id, tenant_id, slug, name, kind, provider, primary_model, steps, default_plan, sort_order)
     VALUES (?, ?, ?, ?, 'customer', ?, ?, '[]', '__auto__', ?)`,
    [id, tenantId, slug, slug, providerOfModel(model), model, order + 1],
  );
  return id;
}

// ── 구독 매출 ────────────────────────────────────────────────────
export const SubscriptionRowSchema = z.object({
  /** SDK와 같은 salt로 HMAC 한 64자 hex(브라우저에서 해시한 뒤 보낸다 — 원문 ID는 서버에 오지 않는다) */
  userRef: z.string().trim().toLowerCase().regex(HEX64, 'user_ref는 64자 hex(HMAC-SHA256)여야 합니다'),
  service: z.string().trim().min(1),
  plan: z.string().trim().min(1).max(40),
  feeKrw: z.number().int().min(0).max(1_000_000_000),
  billingPeriod: z.enum(['monthly', 'annual']).default('monthly'),
  startedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  status: z.enum(['active', 'trial', 'past_due', 'canceled']).default('active'),
  seats: z.number().int().min(1).max(100_000).default(1),
});

export interface SubscriptionImportResult {
  accepted: number;
  rejected: { index: number; errors: string[] }[];
  unknownServices: string[];
  total: number;
}

/** 구독 목록 저장. replace면 기존 구독을 지우고 새로 넣는다(월마다 최신 목록으로 덮어쓰기) */
export async function importSubscriptions(
  db: DB,
  tenantId: string,
  rows: unknown,
  mode: 'replace' | 'append' = 'replace',
): Promise<SubscriptionImportResult> {
  if (!Array.isArray(rows))
    return {
      accepted: 0,
      rejected: [{ index: -1, errors: ['rows 배열이 필요합니다'] }],
      unknownServices: [],
      total: 0,
    };
  if (rows.length > 200_000)
    return {
      accepted: 0,
      rejected: [{ index: -1, errors: ['한 번에 20만 행까지 받습니다'] }],
      unknownServices: [],
      total: 0,
    };
  const services = new Map(
    (
      (await db.all('SELECT id, slug, name FROM services WHERE tenant_id = ?', [tenantId])) as {
        id: string;
        slug: string;
        name: string;
      }[]
    ).flatMap((s) => [
      [s.slug, s.id],
      [s.name, s.id],
    ]),
  );
  const rejected: SubscriptionImportResult['rejected'] = [];
  const unknown = new Set<string>();
  const ok: (readonly unknown[])[] = [];
  const today = kstToday();
  const seen = new Set<string>();
  rows.forEach((raw, index) => {
    const p = SubscriptionRowSchema.safeParse(raw);
    if (!p.success) {
      rejected.push({ index, errors: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
      return;
    }
    const r = p.data;
    const sid = services.get(r.service);
    if (!sid) {
      unknown.add(r.service);
      rejected.push({ index, errors: [`service: 등록되지 않은 서비스 "${r.service}"`] });
      return;
    }
    const started = r.startedAt ?? today;
    const key = `${sid}|${r.userRef}|${r.plan}|${started}`;
    if (seen.has(key)) return;
    seen.add(key);
    ok.push([
      tenantId,
      sid,
      r.userRef,
      shortIdOf(r.userRef),
      r.plan,
      r.billingPeriod,
      r.feeKrw,
      r.seats,
      r.status,
      started,
    ]);
  });
  await db.tx(async (t) => {
    if (mode === 'replace') await t.run('DELETE FROM subscriptions WHERE tenant_id = ?', [tenantId]);
    else if (ok.length)
      // append: 같은 키가 있으면 새 값으로(지우고 넣기)
      for (const r of ok)
        await t.run(
          'DELETE FROM subscriptions WHERE service_id = ? AND user_ref = ? AND plan_name = ? AND started_at = ?',
          [r[1], r[2], r[4], r[9]],
        );
    await t.insertMany(
      'subscriptions',
      [
        'tenant_id',
        'service_id',
        'user_ref',
        'short_id',
        'plan_name',
        'billing_period',
        'fee_krw',
        'seats',
        'status',
        'started_at',
      ],
      ok,
    );
    await audit(t, tenantId, 'subscriptions.import', tenantId, {
      mode,
      accepted: ok.length,
      rejected: rejected.length,
    });
  });
  const total = Number(
    (
      (await db.get('SELECT COUNT(*) AS n FROM subscriptions WHERE tenant_id = ?', [tenantId])) as {
        n: number;
      }
    ).n,
  );
  return { accepted: ok.length, rejected: rejected.slice(0, 200), unknownServices: [...unknown], total };
}

// ── API 키 ───────────────────────────────────────────────────────
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export interface ApiKeyRow {
  id: number;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** 새 키 발급 — 원문(key)은 이 반환값에서 한 번만 볼 수 있다 */
export async function createApiKey(
  db: DB,
  tenantId: string,
  name = '기본 키',
): Promise<ApiKeyRow & { key: string }> {
  const bytes = randomBytes(30);
  const key = `mp_live_${Array.from(bytes, (b) => B62[b % 62]).join('')}`;
  const prefix = `${key.slice(0, 12)}…`;
  const label = name.trim().slice(0, 40) || '기본 키';
  const id = await db.insertId(
    'INSERT INTO api_keys(tenant_id, name, prefix, key_hash) VALUES (?, ?, ?, ?)',
    [tenantId, label, prefix, sha256(key)],
  );
  await audit(db, tenantId, 'apikey.create', String(id), { name: label, prefix });
  const row = (await listApiKeys(db, tenantId)).find((k) => k.id === id)!;
  return { ...row, key };
}

export async function listApiKeys(db: DB, tenantId: string): Promise<ApiKeyRow[]> {
  const rows = (await db.all(
    'SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE tenant_id = ? ORDER BY id DESC',
    [tenantId],
  )) as {
    id: number;
    name: string;
    prefix: string;
    created_at: string;
    last_used_at: string | null;
    revoked_at: string | null;
  }[];
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    prefix: r.prefix,
    createdAt: kstStamp(r.created_at),
    lastUsedAt: r.last_used_at ? kstStamp(r.last_used_at) : null,
    revokedAt: r.revoked_at ? kstStamp(r.revoked_at) : null,
  }));
}

export async function revokeApiKey(db: DB, tenantId: string, id: number): Promise<boolean> {
  const r = await db.run(
    'UPDATE api_keys SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL',
    [id, tenantId],
  );
  if (r.changes) await audit(db, tenantId, 'apikey.revoke', String(id), {});
  return r.changes > 0;
}

/** 키 원문 → 테넌트 id(폐기·없는 키면 null). 마지막 사용 시각은 1분에 한 번만 갱신 */
export async function resolveApiKey(db: DB, key: string | null | undefined): Promise<string | null> {
  if (!key?.startsWith('mp_live_') || key.length > 100) return null;
  const row = (await db.get(
    'SELECT id, tenant_id, last_used_at FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL',
    [sha256(key)],
  )) as { id: number; tenant_id: string; last_used_at: string | null } | undefined;
  if (!row) return null;
  const last = row.last_used_at
    ? new Date(
        String(row.last_used_at).replace(' ', 'T') + (String(row.last_used_at).includes('T') ? '' : 'Z'),
      ).getTime()
    : 0;
  if (!last || Date.now() - last > 60_000)
    await db.run('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [row.id]);
  return row.tenant_id;
}

// ── 단가표 ───────────────────────────────────────────────────────
export interface PriceRow {
  provider: string;
  model: string;
  label: string;
  effectiveFrom: string;
  /** USD / 1M 토큰 */
  input: number;
  output: number;
  cachedInput: number | null;
  cacheWrite: number | null;
  /** 'default' = 공통 기본표, 'custom' = 이 워크스페이스가 고친 값 */
  source: 'default' | 'custom';
  note: string | null;
}

/** 지금 적용되는 단가(모델별 최신 행) */
export async function listPrices(db: DB, tenantId: string): Promise<PriceRow[]> {
  await ensurePricePrecision(db);
  const rows = (await db.all(
    "SELECT * FROM model_pricing WHERE tenant_id = '' OR tenant_id = ? ORDER BY model, effective_from DESC",
    [tenantId],
  )) as {
    tenant_id: string;
    provider: string;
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
  const custom = new Set(rows.filter((r) => r.tenant_id === tenantId).map((r) => r.model));
  const out = new Map<string, PriceRow>();
  for (const r of rows) {
    if (custom.has(r.model) && r.tenant_id !== tenantId) continue;
    if (out.has(r.model)) continue;
    // micro가 정본, 없는 구 DB는 milli 폴백
    const usd = (micro: number | null | undefined, milli: number | null) =>
      micro != null ? Number(micro) / 1_000_000 : milli === null ? null : Number(milli) / 1000;
    out.set(r.model, {
      provider: r.provider,
      model: r.model,
      label: r.label,
      effectiveFrom: String(r.effective_from).slice(0, 10),
      input: usd(r.input_micro, r.input_milli)!,
      output: usd(r.output_micro, r.output_milli)!,
      cachedInput: usd(r.cached_input_micro, r.cached_input_milli),
      cacheWrite: usd(r.cache_write_micro, r.cache_write_milli),
      source: r.tenant_id === tenantId ? 'custom' : 'default',
      note: r.source_note,
    });
  }
  return [...out.values()].sort(
    (a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model),
  );
}

export const PriceInputSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'google', 'other']),
  model: z.string().trim().min(1).max(80),
  label: z.string().trim().max(80).optional(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  input: z.number().min(0).max(10_000),
  output: z.number().min(0).max(10_000),
  cachedInput: z.number().min(0).max(10_000).nullable().optional(),
  cacheWrite: z.number().min(0).max(10_000).nullable().optional(),
  note: z.string().trim().max(200).optional(),
});

/** 이 워크스페이스의 단가 추가·수정(USD/1M 토큰 → micro 정수로 저장, milli는 구 DB 호환용 병행 기록) */
export async function upsertPrice(
  db: DB,
  tenantId: string,
  input: unknown,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const p = PriceInputSchema.safeParse(input);
  if (!p.success)
    return { ok: false, errors: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const v = p.data;
  const milli = (x: number | null | undefined) =>
    x === null || x === undefined ? null : Math.round(x * 1000);
  const micro = (x: number | null | undefined) =>
    x === null || x === undefined ? null : Math.round(x * 1_000_000);
  await ensurePricePrecision(db);
  const model = normalizeModel(v.model);
  await db.tx(async (t) => {
    await t.run('DELETE FROM model_pricing WHERE tenant_id = ? AND model = ? AND effective_from = ?', [
      tenantId,
      model,
      v.effectiveFrom,
    ]);
    await t.run(
      `INSERT INTO model_pricing(tenant_id, provider, model, label, effective_from, input_milli, output_milli, cached_input_milli, cache_write_milli, input_micro, output_micro, cached_input_micro, cache_write_micro, source_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        tenantId,
        v.provider,
        model,
        v.label || model,
        v.effectiveFrom,
        milli(v.input),
        milli(v.output),
        milli(v.cachedInput),
        milli(v.cacheWrite),
        micro(v.input),
        micro(v.output),
        micro(v.cachedInput),
        micro(v.cacheWrite),
        v.note || '직접 입력',
      ],
    );
    await audit(t, tenantId, 'price.upsert', model, v);
  });
  return { ok: true };
}

/** 이 워크스페이스가 고친 단가를 지우고 공통 기본표로 되돌린다 */
export async function resetPrice(db: DB, tenantId: string, model: string): Promise<boolean> {
  const r = await db.run('DELETE FROM model_pricing WHERE tenant_id = ? AND model = ?', [tenantId, model]);
  if (r.changes) await audit(db, tenantId, 'price.reset', model, {});
  return r.changes > 0;
}

/** 단가를 바꾼 뒤 이미 저장된 호출의 금액을 다시 계산한다(단가 미등록이던 호출도 이때 잡힌다) */
export async function recalcCosts(
  db: DB,
  tenantId: string,
): Promise<{ calls: number; priced: number; unpriced: number; changed: number }> {
  const book = await loadPriceBook(db, tenantId);
  const calls = (await db.all(
    `SELECT id, model, input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, day, priced, cost_usd_micros, trace_uid
       FROM llm_calls WHERE tenant_id = ?`,
    [tenantId],
  )) as {
    id: number;
    model: string;
    input_tokens: number;
    output_tokens: number;
    cached_input_tokens: number;
    cache_write_tokens: number;
    day: string;
    priced: number;
    cost_usd_micros: number;
    trace_uid: string;
  }[];
  const updates: [number, number, number][] = [];
  let priced = 0;
  for (const c of calls) {
    const price = book.find(c.model, String(c.day).slice(0, 10));
    const cost = price
      ? callCostMicros(
          {
            inputTokens: Number(c.input_tokens),
            outputTokens: Number(c.output_tokens),
            cachedInputTokens: Number(c.cached_input_tokens),
            cacheWriteTokens: Number(c.cache_write_tokens),
          },
          price,
        )
      : 0;
    if (price) priced++;
    if (cost !== Number(c.cost_usd_micros) || (price ? 1 : 0) !== Number(c.priced))
      updates.push([Number(c.id), cost, price ? 1 : 0]);
  }
  await db.tx(async (t) => {
    if (t.dialect === 'pg') {
      for (let i = 0; i < updates.length; i += 5000) {
        const chunk = updates.slice(i, i + 5000);
        const values = chunk.map(() => '(?::bigint, ?::bigint, ?::smallint)').join(', ');
        await t.run(
          `UPDATE llm_calls AS c SET cost_usd_micros = v.cost, priced = v.priced FROM (VALUES ${values}) AS v(id, cost, priced) WHERE c.id = v.id`,
          chunk.flat(),
        );
      }
    } else {
      for (const [id, cost, p] of updates)
        await t.run('UPDATE llm_calls SET cost_usd_micros = ?, priced = ? WHERE id = ?', [cost, p, id]);
    }
    await t.run(
      `UPDATE traces SET cost_usd_micros = COALESCE((SELECT SUM(c.cost_usd_micros) FROM llm_calls c
          WHERE c.tenant_id = traces.tenant_id AND c.trace_uid = traces.trace_uid AND c.day = traces.day), 0)
        WHERE tenant_id = ?`,
      [tenantId],
    );
    await rebuildRollupsFor(t, tenantId);
    await audit(t, tenantId, 'costs.recalc', tenantId, { changed: updates.length });
  });
  return { calls: calls.length, priced, unpriced: calls.length - priced, changed: updates.length };
}

// ── 집계 ─────────────────────────────────────────────────────────
/** 한 테넌트의 일별 집계를 원시 데이터에서 다시 만든다(기간을 주면 그 기간만) */
export async function rebuildRollupsFor(db: DB, tenantId: string, from?: string, to?: string): Promise<void> {
  const range = from && to ? ' AND day BETWEEN ? AND ?' : '';
  const args = from && to ? [tenantId, from, to] : [tenantId];
  await db.run(`DELETE FROM rollup_daily WHERE tenant_id = ?${range}`, args);
  await db.run(
    `INSERT INTO rollup_daily(tenant_id, service_id, day, calls, traces, retries, aborted, input_tokens, output_tokens, cost_usd_micros, success_traces, untagged_traces)
     SELECT c.tenant_id, c.service_id, c.day, c.calls, COALESCE(t.traces, 0), c.retries, c.aborted, c.inp, c.outp, c.cost,
            COALESCE(t.success, 0), COALESCE(t.untagged, 0)
       FROM (SELECT tenant_id, service_id, day, COUNT(*) AS calls, SUM(is_retry) AS retries, SUM(stream_aborted) AS aborted,
                    SUM(input_tokens) AS inp, SUM(output_tokens) AS outp, SUM(cost_usd_micros) AS cost
               FROM llm_calls WHERE priced = 1 AND tenant_id = ?${range} GROUP BY tenant_id, service_id, day) c
       LEFT JOIN (SELECT tenant_id, service_id, day, COUNT(*) AS traces, SUM(success) AS success,
                         SUM(CASE WHEN user_ref IS NULL THEN 1 ELSE 0 END) AS untagged
                    FROM traces WHERE tenant_id = ?${range} GROUP BY tenant_id, service_id, day) t
         ON t.tenant_id = c.tenant_id AND t.service_id = c.service_id AND t.day = c.day`,
    [...args, ...args],
  );
  await db.run(`DELETE FROM user_usage_daily WHERE tenant_id = ?${range}`, args);
  await db.run(
    `INSERT INTO user_usage_daily(tenant_id, service_id, user_ref, day, traces, calls, cost_usd_micros)
     SELECT tenant_id, service_id, user_ref, day, COUNT(*), SUM(call_count), SUM(cost_usd_micros)
       FROM traces WHERE user_ref IS NOT NULL AND tenant_id = ?${range}
      GROUP BY tenant_id, service_id, user_ref, day`,
    args,
  );
}

// ── CSV 사용량 저장 ──────────────────────────────────────────────
export interface UsageImportResult {
  ok: boolean;
  importId?: number;
  error?: string;
  tasks: number;
  calls: number;
  costMicros: number;
  services: string[];
  droppedUserRefs: number;
  unpricedCalls: number;
  period: { from: string; to: string } | null;
}

/** n개로 정수를 나누되 합계가 정확히 같게(앞쪽부터 1씩 더) */
function split(total: number, n: number, k: number): number {
  const base = Math.floor(total / n);
  return base + (k < total - base * n ? 1 : 0);
}

/**
 * analyzeCsv({collect: true})의 records를 저장한다.
 * 합계 행(requests > 1)은 요청 수만큼 업무로 나누고, 토큰·금액은 합계가 정확히 같게 나눈다.
 * trace_id가 있으면 같은 trace의 호출을 한 업무로 묶는다.
 */
export async function saveUsageImport(
  db: DB,
  tenantId: string,
  input: { fileName: string; sha256: string; records: UsageRecord[]; requestCountKnown: boolean },
): Promise<UsageImportResult> {
  const empty = {
    tasks: 0,
    calls: 0,
    costMicros: 0,
    services: [],
    droppedUserRefs: 0,
    unpricedCalls: 0,
    period: null,
  };
  if (!input.requestCountKnown)
    return {
      ok: false,
      error:
        '합계 파일인데 요청 수 컬럼이 없어 업무 1건 원가를 정확히 계산할 수 없습니다. 요청 수(requests) 컬럼을 매핑하세요.',
      ...empty,
    };
  if (input.records.length === 0) return { ok: false, error: '저장할 행이 없습니다', ...empty };
  const tasks = input.records.reduce((a, r) => a + (r.traceId ? 1 : r.requests), 0);
  if (tasks > MAX_IMPORT_TASKS)
    return {
      ok: false,
      error: `한 번에 업무 ${MAX_IMPORT_TASKS.toLocaleString('ko-KR')}건까지 저장합니다(이 파일은 ${tasks.toLocaleString('ko-KR')}건). 기간을 나눠 올려 주세요.`,
      ...empty,
    };
  const dup = await db.get('SELECT id, created_at FROM csv_imports WHERE tenant_id = ? AND sha256 = ?', [
    tenantId,
    input.sha256,
  ]);
  if (dup)
    return {
      ok: false,
      error: '이미 저장한 파일입니다(같은 내용). 다시 넣으려면 설정 → 가져오기 기록에서 먼저 되돌리세요.',
      ...empty,
    };

  let from = '';
  let to = '';
  let droppedUserRefs = 0;
  let unpricedCalls = 0;
  let costMicros = 0;
  const services = new Set<string>();
  let importId = 0;
  let callCount = 0;
  await db.tx(async (t) => {
    importId = await t.insertId(
      'INSERT INTO csv_imports(tenant_id, file_name, sha256, rows, requests, cost_usd_micros) VALUES (?, ?, ?, ?, ?, ?)',
      [tenantId, input.fileName.slice(0, 200), input.sha256, input.records.length, tasks, 0],
    );
    const svcIds = new Map<string, string>();
    const calls: (readonly unknown[])[] = [];
    const traceMap = new Map<
      string,
      {
        svc: string;
        user: string | null;
        day: string;
        status: string;
        calls: number;
        retries: number;
        cost: number;
        synthetic: boolean;
      }
    >();
    for (let i = 0; i < input.records.length; i++) {
      const r = input.records[i]!;
      const slug = slugify(r.service);
      let sid = svcIds.get(slug);
      if (!sid) {
        sid = await ensureService(t, tenantId, slug, r.model);
        svcIds.set(slug, sid);
        // 자동 생성된 서비스의 표시 이름은 CSV의 원래 이름으로
        await t.run(
          "UPDATE services SET name = ? WHERE id = ? AND default_plan = '__auto__' AND name = slug",
          [r.service.slice(0, 60), sid],
        );
        services.add(r.service);
      }
      const day = kstDay(r.ts);
      if (!from || day < from) from = day;
      if (!to || day > to) to = day;
      let user = r.userRef ? r.userRef.toLowerCase() : null;
      if (user && !HEX64.test(user)) {
        user = null;
        droppedUserRefs++;
      }
      const n = r.traceId ? 1 : r.requests;
      if (!r.priced) unpricedCalls += n;
      costMicros += r.micros;
      for (let k = 0; k < n; k++) {
        const uid = r.traceId ? `csv:${importId}:${r.traceId}` : `csv:${importId}:${i}:${k}`;
        const cost = split(r.micros, n, k);
        calls.push([
          tenantId,
          sid,
          uid,
          null,
          r.provider ?? providerOfModel(r.model),
          r.model,
          r.priced ? 1 : 0,
          split(r.inputTokens, n, k),
          split(r.outputTokens, n, k),
          split(r.cachedInputTokens, n, k),
          split(r.cacheWriteTokens, n, k),
          day,
          r.ts,
          r.status,
          r.isRetry ? 1 : 0,
          cost,
        ]);
        const tr = traceMap.get(uid) ?? {
          svc: sid,
          user,
          day,
          status: r.status,
          calls: 0,
          retries: 0,
          cost: 0,
          synthetic: !r.traceId,
        };
        tr.calls++;
        if (r.isRetry) tr.retries++;
        if (r.status !== 'ok') tr.status = r.status;
        tr.cost += cost;
        traceMap.set(uid, tr);
      }
    }
    callCount = calls.length;
    await t.insertMany(
      'llm_calls',
      [
        'tenant_id',
        'service_id',
        'trace_uid',
        'span_name',
        'provider',
        'model',
        'priced',
        'input_tokens',
        'output_tokens',
        'cached_input_tokens',
        'cache_write_tokens',
        'day',
        'started_at',
        'status',
        'is_retry',
        'cost_usd_micros',
      ],
      calls,
    );
    await t.insertMany(
      'traces',
      [
        'tenant_id',
        'service_id',
        'trace_uid',
        'user_ref',
        'day',
        'started_at',
        'status',
        'success',
        'call_count',
        'retry_count',
        'synthetic',
        'cost_usd_micros',
      ],
      [...traceMap.entries()].map(([uid, v]) => [
        tenantId,
        v.svc,
        uid,
        v.user,
        v.day,
        `${v.day}T00:00:00+09:00`,
        v.status,
        v.status === 'ok' ? 1 : 0,
        v.calls,
        v.retries,
        v.synthetic ? 1 : 0,
        v.cost,
      ]),
    );
    await t.run('UPDATE csv_imports SET cost_usd_micros = ?, period_from = ?, period_to = ? WHERE id = ?', [
      costMicros,
      from,
      to,
      importId,
    ]);
    await rebuildRollupsFor(t, tenantId, from, to);
    await audit(t, tenantId, 'usage.import', String(importId), { file: input.fileName, tasks, costMicros });
  });
  return {
    ok: true,
    importId,
    tasks,
    calls: callCount,
    costMicros,
    services: [...services],
    droppedUserRefs,
    unpricedCalls,
    period: { from, to },
  };
}

export interface ImportRow {
  id: number;
  fileName: string;
  rows: number;
  requests: number;
  costMicros: number;
  periodFrom: string | null;
  periodTo: string | null;
  createdAt: string;
  /** 실제로 저장된 업무·호출 수 */
  tasks: number;
  calls: number;
  /** trace_id가 없어 호출 1건 = 업무 1건으로 센 업무 수 */
  perCallTasks: number;
}

export async function listImports(db: DB, tenantId: string): Promise<ImportRow[]> {
  const rows = (await db.all('SELECT * FROM csv_imports WHERE tenant_id = ? ORDER BY id DESC', [
    tenantId,
  ])) as {
    id: number;
    file_name: string;
    rows: number;
    requests: number;
    cost_usd_micros: number;
    period_from: string | null;
    period_to: string | null;
    created_at: string;
  }[];
  const out: ImportRow[] = [];
  for (const r of rows) {
    const t = (await db.get(
      `SELECT COUNT(*) AS tasks, SUM(call_count) AS calls, SUM(synthetic) AS per_call
         FROM traces WHERE tenant_id = ? AND trace_uid LIKE ?`,
      [tenantId, `csv:${Number(r.id)}:%`],
    )) as { tasks: unknown; calls: unknown; per_call: unknown } | undefined;
    out.push({
      ...importBase(r),
      tasks: Number(t?.tasks ?? 0),
      calls: Number(t?.calls ?? 0),
      perCallTasks: Number(t?.per_call ?? 0),
    });
  }
  return out;
}

function importBase(r: {
  id: number;
  file_name: string;
  rows: number;
  requests: number;
  cost_usd_micros: number;
  period_from: string | null;
  period_to: string | null;
  created_at: string;
}) {
  return {
    id: Number(r.id),
    fileName: r.file_name,
    rows: Number(r.rows),
    requests: Number(r.requests),
    costMicros: Number(r.cost_usd_micros),
    periodFrom: r.period_from ? String(r.period_from).slice(0, 10) : null,
    periodTo: r.period_to ? String(r.period_to).slice(0, 10) : null,
    createdAt: kstStamp(r.created_at),
  };
}

/** CSV 가져오기 되돌리기 — 그 파일로 들어온 호출·업무를 지우고 집계를 다시 만든다 */
export async function deleteImport(db: DB, tenantId: string, id: number): Promise<boolean> {
  const imp = (await db.get('SELECT period_from, period_to FROM csv_imports WHERE id = ? AND tenant_id = ?', [
    id,
    tenantId,
  ])) as { period_from: string | null; period_to: string | null } | undefined;
  if (!imp) return false;
  const like = `csv:${id}:%`;
  await db.tx(async (t) => {
    await t.run('DELETE FROM llm_calls WHERE tenant_id = ? AND trace_uid LIKE ?', [tenantId, like]);
    await t.run('DELETE FROM traces WHERE tenant_id = ? AND trace_uid LIKE ?', [tenantId, like]);
    await t.run('DELETE FROM csv_imports WHERE id = ?', [id]);
    if (imp.period_from && imp.period_to)
      await rebuildRollupsFor(
        t,
        tenantId,
        String(imp.period_from).slice(0, 10),
        String(imp.period_to).slice(0, 10),
      );
    await audit(t, tenantId, 'usage.import.delete', String(id), {});
  });
  return true;
}

async function audit(t: DB, tenantId: string, action: string, target: string, detail: unknown) {
  await t.run('INSERT INTO audit_logs(tenant_id, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)', [
    tenantId,
    'local-admin',
    action,
    target,
    JSON.stringify(detail).slice(0, 2000),
  ]);
}
