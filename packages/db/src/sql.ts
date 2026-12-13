/**
 * DB 추상화 — SQLite(로컬 데모)와 PostgreSQL(운영·Supabase)이 같은 쿼리 코드를 쓴다.
 *  - 쿼리는 `?` 자리표시자로 쓴다. PG에서는 $1, $2…로 바꿔 보낸다.
 *  - 금액·카운트는 숫자, 날짜는 'YYYY-MM-DD' 문자열, 시각은 KST ISO 문자열로 돌려준다(두 DB 결과가 같게).
 *  - 플래그는 0/1 정수(BOOLEAN 대신 SMALLINT) — 두 스키마가 같은 비교식을 쓰게.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import Database from 'better-sqlite3';

export type Dialect = 'sqlite' | 'pg';
export type Params = readonly unknown[];

export interface Sql {
  readonly dialect: Dialect;
  // biome-ignore lint/suspicious/noExplicitAny: 행 타입은 호출부에서 단언한다
  all<T = any>(q: string, params?: Params): Promise<T[]>;
  // biome-ignore lint/suspicious/noExplicitAny: 행 타입은 호출부에서 단언한다
  get<T = any>(q: string, params?: Params): Promise<T | undefined>;
  run(q: string, params?: Params): Promise<{ changes: number }>;
  /** INSERT 후 새 id(PG는 RETURNING id를 붙인다) */
  insertId(q: string, params?: Params): Promise<number>;
  /** 여러 문장 스크립트(자리표시자 없음) */
  exec(script: string): Promise<void>;
  /** 트랜잭션. 안에서 다시 tx를 부르면 같은 트랜잭션을 쓴다 */
  tx<T>(fn: (t: Sql) => Promise<T>): Promise<T>;
  /** 대량 INSERT(시드·수집) — PG는 다중 VALUES로 묶어 왕복을 줄인다 */
  insertMany(table: string, columns: readonly string[], rows: readonly (readonly unknown[])[]): Promise<void>;
  close(): Promise<void>;
}

// ── SQLite ─────────────────────────────────────────────────────
export class SqliteSql implements Sql {
  readonly dialect = 'sqlite' as const;
  private readonly cache = new Map<string, Database.Statement>();
  /** 연결 하나를 여러 요청이 나눠 쓰므로 트랜잭션은 한 번에 하나씩(대기열). 중첩 호출은 ALS로 구분 */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly inTx = new AsyncLocalStorage<boolean>();

  constructor(readonly raw: Database.Database) {}

  static open(path: string, opts: { readonly?: boolean; fileMustExist?: boolean } = {}): SqliteSql {
    const db = new Database(/*turbopackIgnore: true*/ path, {
      readonly: opts.readonly ?? false,
      fileMustExist: opts.fileMustExist ?? false,
    });
    if (!opts.readonly) db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    return new SqliteSql(db);
  }

  private stmt(q: string): Database.Statement {
    let s = this.cache.get(q);
    if (!s) {
      s = this.raw.prepare(q);
      this.cache.set(q, s);
    }
    return s;
  }

  async all<T>(q: string, params: Params = []): Promise<T[]> {
    return this.stmt(q).all(...(params as unknown[])) as T[];
  }
  async get<T>(q: string, params: Params = []): Promise<T | undefined> {
    return this.stmt(q).get(...(params as unknown[])) as T | undefined;
  }
  async run(q: string, params: Params = []): Promise<{ changes: number }> {
    return { changes: this.stmt(q).run(...(params as unknown[])).changes };
  }
  async insertId(q: string, params: Params = []): Promise<number> {
    return Number(this.stmt(q).run(...(params as unknown[])).lastInsertRowid);
  }
  async exec(script: string): Promise<void> {
    this.raw.exec(script);
  }
  async tx<T>(fn: (t: Sql) => Promise<T>): Promise<T> {
    // 같은 트랜잭션 안에서 다시 부른 경우(중첩)만 그대로 실행한다. 다른 요청의 트랜잭션은 줄을 선다.
    if (this.inTx.getStore()) return fn(this);
    const run = () =>
      this.inTx.run(true, async () => {
        this.raw.exec('BEGIN');
        try {
          const r = await fn(this);
          this.raw.exec('COMMIT');
          return r;
        } catch (e) {
          this.raw.exec('ROLLBACK');
          throw e;
        }
      });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }
  async insertMany(
    table: string,
    columns: readonly string[],
    rows: readonly (readonly unknown[])[],
  ): Promise<void> {
    if (rows.length === 0) return;
    const s = this.raw.prepare(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    );
    await this.tx(async () => {
      for (const r of rows) s.run(...(r as unknown[]));
    });
  }
  async close(): Promise<void> {
    this.raw.close();
  }
}

// ── PostgreSQL ─────────────────────────────────────────────────
/** `?` → `$n` (작은따옴표 문자열 안의 ?는 그대로) */
export function toPgPlaceholders(q: string): string {
  let out = '';
  let n = 0;
  let inStr = false;
  for (let i = 0; i < q.length; i++) {
    const c = q[i] as string;
    if (c === "'") inStr = !inStr;
    if (c === '?' && !inStr) out += `$${++n}`;
    else out += c;
  }
  return out;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Date → KST ISO('2026-12-10T09:12:00+09:00') — SQLite에 저장한 문자열과 같은 모양 */
export function toKstIso(d: Date): string {
  const k = new Date(d.getTime() + 9 * 3600_000);
  return `${k.getUTCFullYear()}-${pad(k.getUTCMonth() + 1)}-${pad(k.getUTCDate())}T${pad(k.getUTCHours())}:${pad(k.getUTCMinutes())}:${pad(k.getUTCSeconds())}+09:00`;
}

/** '2026-12-10 00:20:00.123+00' → Date (JS는 '+00' 같은 시간대 표기를 못 읽는다) */
export function parsePgTimestamp(v: string): Date {
  let t = v.trim().replace(' ', 'T');
  const m = /([+-]\d{2})(:?(\d{2}))?(:?\d{2})?$/.exec(t);
  if (m) t = `${t.slice(0, m.index)}${m[1]}:${m[3] ?? '00'}`;
  return new Date(t);
}

interface PgQueryable {
  query(q: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
}
interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgQueryable & { release(): void }>;
  end(): Promise<void>;
}

export class PgSql implements Sql {
  readonly dialect = 'pg' as const;
  constructor(
    private readonly pool: PgPoolLike,
    private readonly client: PgQueryable | null = null,
  ) {}

  /** DATABASE_URL로 풀을 만든다. Supabase는 SSL 필수 → sslmode가 없으면 SSL을 켠다(로컬 주소 제외) */
  static async connect(url: string): Promise<PgSql> {
    const pg = (await import('pg')).default;
    // 타입 파서: int8·numeric → number, date → 문자열, timestamptz → KST ISO 문자열
    pg.types.setTypeParser(20, (v: string) => Number(v));
    pg.types.setTypeParser(1700, (v: string) => Number(v));
    pg.types.setTypeParser(1082, (v: string) => v);
    pg.types.setTypeParser(1184, (v: string) => toKstIso(parsePgTimestamp(v)));
    pg.types.setTypeParser(1114, (v: string) => toKstIso(parsePgTimestamp(`${v}+00`)));
    const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
    const pool = new pg.Pool({
      connectionString: url,
      max: Number(process.env.MARGINPROOF_PG_POOL ?? 5),
      ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: false },
    });
    return new PgSql(pool as unknown as PgPoolLike);
  }

  private q(): PgQueryable {
    return this.client ?? this.pool;
  }
  async all<T>(q: string, params: Params = []): Promise<T[]> {
    return (await this.q().query(toPgPlaceholders(q), params as unknown[])).rows as T[];
  }
  async get<T>(q: string, params: Params = []): Promise<T | undefined> {
    return (await this.all<T>(q, params))[0];
  }
  async run(q: string, params: Params = []): Promise<{ changes: number }> {
    return { changes: (await this.q().query(toPgPlaceholders(q), params as unknown[])).rowCount ?? 0 };
  }
  async insertId(q: string, params: Params = []): Promise<number> {
    const r = await this.q().query(`${toPgPlaceholders(q)} RETURNING id`, params as unknown[]);
    return Number((r.rows[0] as { id: number | string }).id);
  }
  async exec(script: string): Promise<void> {
    await this.q().query(script);
  }
  async tx<T>(fn: (t: Sql) => Promise<T>): Promise<T> {
    if (this.client) return fn(this);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await fn(new PgSql(this.pool, c));
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async insertMany(
    table: string,
    columns: readonly string[],
    rows: readonly (readonly unknown[])[],
  ): Promise<void> {
    if (rows.length === 0) return;
    // PG 자리표시자 상한(65,535) 안에서 최대한 묶는다
    const per = Math.max(1, Math.min(1000, Math.floor(60_000 / columns.length)));
    await this.tx(async (t) => {
      for (let i = 0; i < rows.length; i += per) {
        const chunk = rows.slice(i, i + per);
        const values = chunk
          .map((_, r) => `(${columns.map((_, c) => `$${r * columns.length + c + 1}`).join(', ')})`)
          .join(', ');
        await (t as PgSql)
          .q()
          .query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${values}`, chunk.flat() as unknown[]);
      }
    });
  }
  async close(): Promise<void> {
    if (!this.client) await this.pool.end();
  }
}

// ── 테넌트 범위 ────────────────────────────────────────────────
/**
 * 연결 핸들에 "지금 보는 회사(테넌트)"를 붙인다. 조회 함수는 getCtx(db)에서 이 값을 읽어
 * 데모(하루마켓)인지 내 워크스페이스인지 판단한다. 쿼리 실행은 안쪽 핸들에 그대로 맡긴다.
 */
export class TenantSql implements Sql {
  constructor(
    readonly inner: Sql,
    readonly tenantId: string,
  ) {}
  get dialect() {
    return this.inner.dialect;
  }
  all<T>(q: string, params?: Params) {
    return this.inner.all<T>(q, params);
  }
  get<T>(q: string, params?: Params) {
    return this.inner.get<T>(q, params);
  }
  run(q: string, params?: Params) {
    return this.inner.run(q, params);
  }
  insertId(q: string, params?: Params) {
    return this.inner.insertId(q, params);
  }
  exec(script: string) {
    return this.inner.exec(script);
  }
  tx<T>(fn: (t: Sql) => Promise<T>): Promise<T> {
    return this.inner.tx((t) => fn(new TenantSql(t, this.tenantId)));
  }
  insertMany(table: string, columns: readonly string[], rows: readonly (readonly unknown[])[]) {
    return this.inner.insertMany(table, columns, rows);
  }
  /** 공유 연결이므로 닫지 않는다(안쪽 핸들의 주인이 닫는다) */
  async close() {}
}

export function withTenant(db: Sql, tenantId: string): TenantSql {
  return new TenantSql(db instanceof TenantSql ? db.inner : db, tenantId);
}

export function tenantOf(db: Sql): string | undefined {
  return db instanceof TenantSql ? db.tenantId : undefined;
}
