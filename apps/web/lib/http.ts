/**
 * API 보호 도구 — 본문 크기 제한 · 호출 횟수 제한 · API 키 비교.
 *
 * 호출 횟수 제한: DATABASE_URL(PostgreSQL)이 있으면 DB 카운터(rate_limits)로 세어
 * 서버리스 인스턴스가 여러 개여도 한도를 공유한다. 없으면(로컬·Docker 단일 인스턴스)
 * 프로세스 메모리에 센다. DB 카운터가 실패하면 메모리로 폴백해 API 자체는 막지 않는다.
 */
import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireJsonContentType } from './csrf';

export const LIMITS = {
  /** 이벤트 500건 × 약 1KB에 여유를 둔 값 */
  // ipPerMinute: 키 조회(DB) 전에 IP만으로 거는 선행 제한 — 틀린 키 홍수가 DB를 두드리지 않게
  ingest: { maxBytes: 1_000_000, perMinute: 300, ipPerMinute: 600 },
  acceptance: { maxBytes: 256_000, perMinute: 300, ipPerMinute: 600 },
  /** GitHub PR 이벤트(보통 수십 KB, 큰 PR도 수 MB) */
  webhook: { maxBytes: 5_000_000, perMinute: 120 },
  /** diff 5MB(zod 상한) + JSON 여유 */
  prAnalyze: { maxBytes: 6_000_000, perMinute: 30 },
  /** CSV 20MB + multipart 여유 */
  imports: { maxBytes: 21_000_000, perMinute: 20 },
  /** 규칙·설정 저장, 미리보기, 시뮬레이션 */
  write: { maxBytes: 64_000, perMinute: 60 },
} as const;

type Fail = { ok: false; res: Response };

/**
 * 요청자 IP — x-forwarded-for는 신뢰 프록시 뒤에서만 믿는다.
 * Vercel(프록시가 헤더를 덮어씀)이거나 MARGINPROOF_TRUST_PROXY=1로 명시한 경우에만
 * 헤더를 쓰고, 직접 노출된 서버에서는 위조 가능한 헤더를 무시하고 'local'로 묶는다
 * (호출 횟수 제한을 IP 바꿔 가며 우회하지 못하게).
 */
export function trustProxy(): boolean {
  return Boolean(process.env.VERCEL) || process.env.MARGINPROOF_TRUST_PROXY === '1';
}

export function clientIp(req: Request): string {
  if (!trustProxy()) return 'local';
  const xf = req.headers.get('x-forwarded-for');
  if (xf) return xf.split(',')[0]!.trim();
  return req.headers.get('x-real-ip')?.trim() || 'local';
}

/** 길이가 달라도 시간이 같게 비교(키를 한 글자씩 맞혀 보는 공격 방지) */
export function safeEqual(a: string | null | undefined, b: string): boolean {
  if (typeof a !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) {
    timingSafeEqual(y, y);
    return false;
  }
  return timingSafeEqual(x, y);
}

/** x-api-key 또는 Authorization: Bearer */
export function apiKeyOf(req: Request): string | null {
  return req.headers.get('x-api-key') ?? req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null;
}

const tooLarge = (max: number) =>
  NextResponse.json(
    { error: `요청 본문은 ${max.toLocaleString('ko-KR')}바이트 이하만 받습니다` },
    { status: 413 },
  );

/**
 * 본문을 최대 maxBytes까지만 읽는다. Content-Length가 크면 읽기 전에, 없거나 거짓이면 읽는 도중에 끊는다.
 */
export async function readBody(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | Fail> {
  const declared = Number(req.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, res: tooLarge(maxBytes) };
  if (!req.body) return { ok: true, bytes: new Uint8Array() };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return { ok: false, res: tooLarge(maxBytes) };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return { ok: true, bytes: out };
}

export async function readText(req: Request, maxBytes: number): Promise<{ ok: true; text: string } | Fail> {
  const b = await readBody(req, maxBytes);
  return b.ok ? { ok: true, text: new TextDecoder().decode(b.bytes) } : b;
}

/**
 * JSON 본문. Content-Type이 application/json이 아니면 본문을 읽지 않고 415,
 * 크기 초과 413, JSON 형식 오류는 value=null(각 라우트가 400으로 처리).
 * text/plain 단순 요청으로 JSON을 밀어 넣는 CSRF를 여기서 끊는다.
 */
export async function readJson(req: Request, maxBytes: number): Promise<{ ok: true; value: unknown } | Fail> {
  const denied = requireJsonContentType(req);
  if (denied) return { ok: false, res: denied };
  const t = await readText(req, maxBytes);
  if (!t.ok) return t;
  try {
    return { ok: true, value: t.text ? JSON.parse(t.text) : null };
  } catch {
    return { ok: true, value: null };
  }
}

// ── 호출 횟수 제한(고정 1분 창) ─────────────────────────────────────
const g = globalThis as unknown as { __mpRate?: Map<string, { start: number; n: number }> };
g.__mpRate ??= new Map();
const buckets = g.__mpRate;
const WINDOW = 60_000;

/**
 * 같은 (이름, id)로 1분에 perMinute번까지. 넘으면 429 + Retry-After.
 * PostgreSQL 배포에서는 DB 카운터로 인스턴스 사이 한도를 공유하고(분 경계 고정 창),
 * 그 밖에는 메모리 카운터(첫 요청부터 1분 창)를 쓴다.
 */
export async function rateLimit(
  name: string,
  id: string,
  perMinute: number,
  now = Date.now(),
): Promise<Fail | null> {
  const key = `${name}:${id}`;
  if (process.env.DATABASE_URL?.trim()) {
    try {
      const { getDb, hitRateLimit, pruneRateLimits } = await import('@marginproof/db');
      const db = await getDb();
      const windowStart = Math.floor(now / WINDOW) * WINDOW;
      const count = await hitRateLimit(db, key, windowStart);
      // 오래된 창 행은 확률적으로 정리한다(하루 지난 것 삭제)
      if (Math.random() < 0.01) void pruneRateLimits(db, windowStart - 24 * 60 * WINDOW).catch(() => {});
      if (count <= perMinute) return null;
      const retry = Math.max(1, Math.ceil((windowStart + WINDOW - now) / 1000));
      return tooMany(perMinute, retry);
    } catch {
      // DB 카운터 실패 시 메모리로 폴백 — 제한 때문에 API가 죽지는 않게
    }
  }
  const b = buckets.get(key);
  if (!b || now - b.start >= WINDOW) {
    buckets.set(key, { start: now, n: 1 });
    if (buckets.size > 10_000) sweep(now);
    return null;
  }
  b.n++;
  if (b.n <= perMinute) return null;
  const retry = Math.max(1, Math.ceil((b.start + WINDOW - now) / 1000));
  return tooMany(perMinute, retry);
}

function tooMany(perMinute: number, retry: number): Fail {
  return {
    ok: false,
    res: NextResponse.json(
      { error: `요청이 너무 많습니다. ${retry}초 뒤에 다시 시도하세요(1분에 ${perMinute}회)` },
      { status: 429, headers: { 'retry-after': String(retry) } },
    ),
  };
}

function sweep(now: number) {
  for (const [k, v] of buckets) if (now - v.start >= WINDOW) buckets.delete(k);
}

// ── 로그인 실패 지연(거부 대신 느리게) ─────────────────────────────
// 프록시 IP를 신뢰하지 않으면 clientIp가 모두 'local'이라, 횟수 제한으로
// 거절하면 공격자가 관리자까지 잠글 수 있다. 그래서 실패만 세고, 한도를
// 넘으면 응답을 늦춘다 — 올바른 비밀번호는 늦어도 결국 통과한다.
const failG = globalThis as unknown as { __mpLoginFail?: Map<string, { start: number; n: number }> };
failG.__mpLoginFail ??= new Map();
const failBuckets = failG.__mpLoginFail;
const FAIL_WINDOW = 10 * 60_000;
/** 이 횟수까지는 지연 없이, 넘으면 실패 1회당 단위 지연이 붙는다 */
export const LOGIN_FREE_FAILURES = 10;

/** 실패 횟수 → 지연(ms). 기본 단위 500ms, 최대 5초 */
export function loginFailureDelayMs(failures: number, unitMs = 500): number {
  if (failures <= LOGIN_FREE_FAILURES) return 0;
  return Math.min(10 * unitMs, (failures - LOGIN_FREE_FAILURES) * unitMs);
}

function currentFailures(id: string, now: number): number {
  const b = failBuckets.get(id);
  if (!b || now - b.start >= FAIL_WINDOW) return 0;
  return b.n;
}

/** 지금까지 쌓인 실패에 대한 지연(ms). 테스트에서는 환경 변수로 단위를 줄인다 */
export function loginDelayMs(id: string, now = Date.now()): number {
  const unit = Number(process.env.MARGINPROOF_ADMIN_LOGIN_DELAY_UNIT_MS);
  return loginFailureDelayMs(currentFailures(id, now), Number.isFinite(unit) && unit >= 0 ? unit : 500);
}

export function noteLoginFailure(id: string, now = Date.now()): number {
  const n = currentFailures(id, now) + 1;
  const b = failBuckets.get(id);
  failBuckets.set(id, { start: b && now - b.start < FAIL_WINDOW ? b.start : now, n });
  if (failBuckets.size > 10_000) {
    for (const [k, v] of failBuckets) if (now - v.start >= FAIL_WINDOW) failBuckets.delete(k);
  }
  return n;
}

export function clearLoginFailures(id: string) {
  failBuckets.delete(id);
}

// 지연만으로는 동시 요청을 막지 못한다(요청마다 따로 기다리므로 100개를 동시에 보내면
// 5초에 100번 추측). 그래서 같은 클라이언트 키의 처리 중 시도를 몇 개로 묶는다.
const slotG = globalThis as unknown as { __mpLoginSlots?: Map<string, number> };
slotG.__mpLoginSlots ??= new Map();
const loginSlots = slotG.__mpLoginSlots;
export const LOGIN_MAX_IN_FLIGHT = 3;

/** 로그인 처리 슬롯을 잡는다. 꽉 찼으면 null, 아니면 반납 함수 */
export function acquireLoginSlot(id: string): (() => void) | null {
  const n = loginSlots.get(id) ?? 0;
  if (n >= LOGIN_MAX_IN_FLIGHT) return null;
  loginSlots.set(id, n + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (loginSlots.get(id) ?? 1) - 1;
    if (left > 0) loginSlots.set(id, left);
    else loginSlots.delete(id);
  };
}

/** 테스트용 */
export function resetRateLimits() {
  buckets.clear();
  failBuckets.clear();
  loginSlots.clear();
}

// ── 수집 API 키 → 어디에 저장할지 ─────────────────────────────────
export type IngestTarget = { kind: 'workspace'; tenantId: string } | { kind: 'sandbox' };

/**
 * 1) 설정 화면에서 발급한 키(mp_live_…) → 내 워크스페이스
 * 2) 환경 변수 MARGINPROOF_INGEST_KEY와 같으면 → 화면에 안 나오는 sandbox(개발·시험용, 설정했을 때만)
 * 3) 그 밖에는 null(401)
 */
export async function resolveIngestKey(key: string | null): Promise<IngestTarget | null> {
  if (!key) return null;
  if (key.startsWith('mp_live_')) {
    const { getWorkspaceDb, resolveApiKey } = await import('@marginproof/db');
    try {
      const tenantId = await resolveApiKey(await getWorkspaceDb(), key);
      return tenantId ? { kind: 'workspace', tenantId } : null;
    } catch {
      return null;
    }
  }
  const dev = process.env.MARGINPROOF_INGEST_KEY;
  if (dev && safeEqual(key, dev)) return { kind: 'sandbox' };
  return null;
}
