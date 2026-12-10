import { existsSync, mkdirSync } from 'node:fs';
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

// 개발 서버 핫리로드에서도 연결을 하나만 유지
const g = globalThis as unknown as { __marginproofDb?: Promise<DB> };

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

export async function closeCached(): Promise<void> {
  const db = await g.__marginproofDb;
  g.__marginproofDb = undefined;
  await db?.close();
}
