import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PgSql, type Sql, SqliteSql } from './sql';

/** 쿼리 코드가 쓰는 DB 핸들 — SQLite 또는 PostgreSQL */
export type DB = Sql;

/** pnpm-workspace.yaml(또는 데모 DB 파일)이 있는 폴더 = 저장소 루트 */
export function findRepoRoot(start = process.cwd()): string {
  let dir = resolve(/*turbopackIgnore: true*/ start);
  for (let i = 0; i < 8; i++) {
    if (existsSync(/*turbopackIgnore: true*/ join(dir, 'pnpm-workspace.yaml'))) return dir;
    // 배포(서버리스) 번들에는 pnpm-workspace.yaml이 없을 수 있어 DB 파일 위치로도 찾는다
    if (existsSync(/*turbopackIgnore: true*/ join(dir, '.data', 'marginproof.db'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(/*turbopackIgnore: true*/ start);
}

export function dbPath(): string {
  const env = process.env.MARGINPROOF_DB_PATH;
  if (env?.trim()) return resolve(/*turbopackIgnore: true*/ env);
  return join(findRepoRoot(), '.data', 'marginproof.db');
}

/** DATABASE_URL이 있으면 PostgreSQL(Supabase 등), 없으면 로컬 SQLite 파일 */
export function databaseUrl(): string | null {
  const u = process.env.DATABASE_URL?.trim();
  return u ? u : null;
}

/** 배포 환경(Vercel 등 읽기 전용 파일시스템)의 SQLite는 읽기 전용으로 연다 */
function readOnlyMode(): boolean {
  return process.env.MARGINPROOF_DB_READONLY === '1' || Boolean(process.env.VERCEL);
}

/** 내 워크스페이스(실데이터) SQLite 파일 — 데모 DB와 따로 둬서 `pnpm db:reset`이 지우지 않는다 */
export function workspaceDbPath(): string {
  const env = process.env.MARGINPROOF_WORKSPACE_DB_PATH;
  if (env?.trim()) return resolve(/*turbopackIgnore: true*/ env);
  return join(findRepoRoot(), '.data', 'workspace.db');
}

// 개발 서버 핫리로드에서도 연결을 하나만 유지
const g = globalThis as unknown as { __marginproofDb?: Promise<DB>; __marginproofWsDb?: Promise<DB> };

/** 공유 연결(Next.js 서버에서 재사용) */
export function getDb(): Promise<DB> {
  if (!g.__marginproofDb) {
    const p = openShared();
    g.__marginproofDb = p;
    // 실패한 연결 시도는 저장하지 않는다 — DB 파일을 만든 뒤 다음 요청에서 다시 시도
    p.catch(() => {
      if (g.__marginproofDb === p) g.__marginproofDb = undefined;
    });
  }
  return g.__marginproofDb;
}

async function openShared(): Promise<DB> {
  const url = databaseUrl();
  if (url) return PgSql.connect(url);
  const p = dbPath();
  if (!existsSync(/*turbopackIgnore: true*/ p)) {
    throw new Error(`데모 DB가 없습니다: ${p}\n저장소 루트에서 \`pnpm db:reset\`을 먼저 실행하세요.`);
  }
  return SqliteSql.open(p, { readonly: readOnlyMode(), fileMustExist: true });
}

/** 쓰기용 새 연결(시드·리셋 스크립트). url을 주면 그 PostgreSQL, null이면 SQLite 강제 */
export async function openForWrite(p = dbPath(), url: string | null = databaseUrl()): Promise<DB> {
  if (url) return PgSql.connect(url);
  mkdirSync(dirname(p), { recursive: true });
  return SqliteSql.open(p);
}

/**
 * 내 워크스페이스 연결. PostgreSQL이면 데모와 같은 DB(테넌트로 구분), SQLite면 별도 파일을 연다.
 * 파일이 없으면 만들고, 스키마는 매번 CREATE IF NOT EXISTS로 맞춘다.
 */
export function getWorkspaceDb(): Promise<DB> {
  if (!g.__marginproofWsDb) {
    const p = openWorkspace();
    g.__marginproofWsDb = p;
    p.catch(() => {
      if (g.__marginproofWsDb === p) g.__marginproofWsDb = undefined;
    });
  }
  return g.__marginproofWsDb;
}

async function openWorkspace(): Promise<DB> {
  const url = databaseUrl();
  if (url) return getDb();
  if (readOnlyMode()) {
    throw new Error(
      '배포 환경(읽기 전용)에서는 SQLite 워크스페이스를 쓸 수 없습니다. DATABASE_URL(PostgreSQL)을 설정하세요.',
    );
  }
  return openWorkspaceFile(workspaceDbPath());
}

/** 워크스페이스 파일을 열고 스키마를 맞춘다(테스트에서 경로를 직접 줄 때도 사용) */
export async function openWorkspaceFile(p: string): Promise<DB> {
  mkdirSync(dirname(p), { recursive: true });
  const db = SqliteSql.open(p);
  const { schemaSql } = await import('./seed');
  await db.exec(schemaSql('sqlite'));
  const { ensureIngestIdempotency } = await import('./migrations');
  await ensureIngestIdempotency(db);
  return db;
}

export async function closeCached(): Promise<void> {
  const db = await g.__marginproofDb?.catch(() => undefined);
  const ws = await g.__marginproofWsDb?.catch(() => undefined);
  g.__marginproofDb = undefined;
  g.__marginproofWsDb = undefined;
  await db?.close();
  if (ws && ws !== db) await ws.close();
  await closeDemoSessions();
}

// ── 데모 세션 오버레이 ─────────────────────────────────────────
// 읽기 전용 배포(Vercel SQLite 동봉)에서도 데모 저장이 되게, 방문자 세션마다
// 데모 DB 복사본을 임시 폴더에 만들어 그 복사본에만 쓴다. 원본과 다른 방문자는
// 영향받지 않는다. 복사본은 첫 쓰기 때만 만들고(읽기만 하는 방문자는 원본을
// 그대로 본다), TTL이 지나거나 세션 수가 상한을 넘으면 가장 오래 안 쓴
// 것부터 지운다. 세션 id는 서버가 HMAC 서명해 발급한 것만 받는다(웹 쪽
// demo-session.ts에서 검증해 내부 id만 넘긴다). 새 복사본 생성은 IP별로도
// 제한해, 쿠키를 바꿔 가며 다른 방문자의 복사본을 밀어내지 못하게 한다.
// 서버리스 인스턴스가 바뀌면 복사본이 없는 인스턴스로 갈 수 있어 그때는 원본
// 상태로 돌아간다 — 데모 임시 변경이므로 허용한다(README에 명시).

/** 세션 복사본 유지 시간. 쿠키 만료와 맞춘다 */
export const DEMO_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
/** 인스턴스당 복사본 상한(복사본 1개 ≈ 데모 DB 크기). 넘으면 가장 오래 안 쓴 것부터 지운다 */
const DEMO_SESSION_MAX = 4;
/**
 * 새 복사본 생성의 IP별 제한 — 쿠키를 바꿔 가며 저장해 다른 방문자의 복사본을
 * 밀어내고 SQLite 백업을 반복시키는 것을 막는다. 이미 있는 복사본의 읽기·쓰기는
 * 세지 않는다. 프록시 IP를 신뢰하지 않는 배포에서는 호출 쪽이 모두 같은 키
 * ('local')를 넘기므로 그만큼 엄격해진다(공개 데모인 Vercel에서는 실제 IP가 온다).
 */
export const DEMO_COPY_CREATE_LIMIT = 3;
export const DEMO_COPY_CREATE_WINDOW_MS = 10 * 60 * 1000;

/** IP별 새 복사본 생성 제한을 넘었을 때. 호출 쪽이 공유 읽기 전용 데모 + 안내로 응답한다 */
export class DemoSessionLimitError extends Error {
  readonly retryAfterSec: number;
  constructor(retryAfterSec: number) {
    super(
      `데모 복사본을 너무 자주 만들고 있어 지금은 공유 읽기 전용 데모로 응답합니다. ${retryAfterSec}초 뒤에 다시 시도하세요.`,
    );
    this.name = 'DemoSessionLimitError';
    this.retryAfterSec = retryAfterSec;
  }
}

const gc = globalThis as unknown as { __marginproofDemoCreations?: Map<string, number[]> };
function demoCreations(): Map<string, number[]> {
  gc.__marginproofDemoCreations ??= new Map();
  return gc.__marginproofDemoCreations;
}

/** 새 복사본 생성을 IP별로 세고, 한도를 넘으면 DemoSessionLimitError를 던진다 */
function recordDemoCopyCreation(ip: string, now: number): void {
  const creations = demoCreations();
  const recent = (creations.get(ip) ?? []).filter((t) => now - t < DEMO_COPY_CREATE_WINDOW_MS);
  if (recent.length >= DEMO_COPY_CREATE_LIMIT) {
    creations.set(ip, recent);
    const retryAfterSec = Math.max(1, Math.ceil((recent[0]! + DEMO_COPY_CREATE_WINDOW_MS - now) / 1000));
    throw new DemoSessionLimitError(retryAfterSec);
  }
  recent.push(now);
  creations.set(ip, recent);
  if (creations.size > 10_000) {
    for (const [k, v] of creations) {
      if (v.every((t) => now - t >= DEMO_COPY_CREATE_WINDOW_MS)) creations.delete(k);
    }
  }
}

const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export function validDemoSessionId(id: string | null | undefined): id is string {
  return typeof id === 'string' && SESSION_ID_RE.test(id);
}

/**
 * 데모 오버레이를 켤지. 기본은 읽기 전용 SQLite 배포에서만 켠다.
 * MARGINPROOF_DEMO_OVERLAY=0이면 끄고(기존 읽기 전용 동작), =1이면 로컬에서도 켠다(시험용).
 * PostgreSQL 배포는 원본에 직접 쓰므로 오버레이가 필요 없다.
 */
export function demoOverlayEnabled(): boolean {
  const env = process.env.MARGINPROOF_DEMO_OVERLAY;
  if (env === '0') return false;
  if (databaseUrl()) return false;
  if (env === '1') return true;
  return readOnlyMode();
}

interface DemoSession {
  db: Promise<DB>;
  path: string;
  lastUsed: number;
}

const gs = globalThis as unknown as { __marginproofDemoSessions?: Map<string, DemoSession> };
function demoSessions(): Map<string, DemoSession> {
  gs.__marginproofDemoSessions ??= new Map();
  return gs.__marginproofDemoSessions;
}

function demoTmpDir(): string {
  const env = process.env.MARGINPROOF_DEMO_TMPDIR;
  return env?.trim() ? resolve(/*turbopackIgnore: true*/ env) : join(tmpdir(), 'marginproof-demo');
}

async function disposeDemoSession(id: string): Promise<void> {
  const sessions = demoSessions();
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  const db = await s.db.catch(() => undefined);
  await db?.close().catch(() => undefined);
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(/*turbopackIgnore: true*/ `${s.path}${suffix}`, { force: true });
  }
}

/** 만료된 복사본과 상한 초과분을 정리한다(새 복사본을 만들 자리 확보) */
async function sweepDemoSessions(now: number, keepId: string): Promise<void> {
  const sessions = demoSessions();
  for (const [id, s] of [...sessions]) {
    if (id !== keepId && now - s.lastUsed > DEMO_SESSION_TTL_MS) await disposeDemoSession(id);
  }
  const rest = [...sessions.entries()]
    .filter(([id]) => id !== keepId)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  while (sessions.size >= DEMO_SESSION_MAX && rest.length > 0) {
    const [id] = rest.shift() as [string, DemoSession];
    await disposeDemoSession(id);
  }
}

/**
 * 데모 읽기용 연결 — 이 세션의 복사본이 이미 있으면 그것을, 없으면 원본을 돌려준다.
 * 읽기만으로 복사본을 만들지는 않는다. 복사본을 읽으면 마지막 사용 시각을
 * 갱신해, 상한 정리(LRU)에서 최근에 본 복사본이 먼저 지워지지 않게 한다.
 */
export async function getDemoDb(sessionId?: string | null, now = Date.now()): Promise<DB> {
  if (!demoOverlayEnabled() || !validDemoSessionId(sessionId)) return getDb();
  const s = demoSessions().get(sessionId);
  if (!s) return getDb();
  if (now - s.lastUsed > DEMO_SESSION_TTL_MS) {
    await disposeDemoSession(sessionId);
    return getDb();
  }
  s.lastUsed = now;
  return s.db;
}

/**
 * 데모 쓰기용 연결 — 세션 복사본이 없으면 원본을 복사해 만든다.
 * 오버레이가 꺼져 있으면 원본 연결을 그대로 돌려준다(로컬 쓰기 가능/PG).
 * 새 복사본을 만들 때만 opts.ip로 IP별 생성 제한을 건다(넘으면
 * DemoSessionLimitError — 이때 기존 복사본은 하나도 지우지 않는다).
 * ip를 주지 않으면 내부 호출로 보고 제한하지 않는다(공유 sandbox 복사본 등).
 */
export async function getDemoDbForWrite(
  sessionId: string,
  opts: { ip?: string; now?: number } = {},
): Promise<DB> {
  if (!demoOverlayEnabled()) return getDb();
  if (!validDemoSessionId(sessionId)) throw new Error('데모 세션 id가 올바르지 않습니다');
  const now = opts.now ?? Date.now();
  const sessions = demoSessions();
  const existing = sessions.get(sessionId);
  if (existing && now - existing.lastUsed <= DEMO_SESSION_TTL_MS) {
    existing.lastUsed = now;
    return existing.db;
  }
  // 제한 검사를 정리(sweep)보다 먼저 한다 — 막힌 요청이 다른 방문자의
  // 복사본을 지우는 일이 없게. 생성 실패 시에도 카운터는 남긴다(백업 반복 방지).
  if (opts.ip) recordDemoCopyCreation(opts.ip, now);
  if (existing) await disposeDemoSession(sessionId);
  await sweepDemoSessions(now, sessionId);

  const dir = demoTmpDir();
  mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  const path = join(dir, `${sessionId}.db`);
  const created = (async (): Promise<DB> => {
    const base = await getDb();
    if (!(base instanceof SqliteSql)) return base;
    // WAL에 남은 내용까지 일관되게 복사한다(파일 복사와 달리 체크포인트 상태 무관)
    await base.raw.backup(/*turbopackIgnore: true*/ path);
    return SqliteSql.open(path);
  })();
  sessions.set(sessionId, { db: created, path, lastUsed: now });
  created.catch(() => {
    if (sessions.get(sessionId)?.db === created) sessions.delete(sessionId);
  });
  return created;
}

/** 테스트·종료용 — 세션 복사본을 모두 닫고 지우며, IP별 생성 카운터도 비운다 */
export async function closeDemoSessions(): Promise<void> {
  for (const id of [...demoSessions().keys()]) await disposeDemoSession(id);
  demoCreations().clear();
}
