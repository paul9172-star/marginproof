import type { DB } from './client';
import { TenantSql } from './sql';

/**
 * 기존 DB 마이그레이션.
 * 스키마 파일은 CREATE IF NOT EXISTS라 이미 만들어진 워크스페이스/데모 DB에
 * 새 컬럼·인덱스가 생기지 않는다. 수집 전에 한 번만 맞춘다.
 *
 * 멱등 원장(ingest_event_keys)을 따로 두는 이유:
 * PostgreSQL llm_calls는 started_at 월 파티션이라 UNIQUE(tenant_id, event_id)를
 * 그대로 걸 수 없다(파티션 키 포함 필요). 재전송 시각이 바뀌어도 중복을 막으려면
 * 파티션 없는 원장의 PRIMARY KEY(tenant_id, event_id)가 정본이어야 한다.
 */
const ensured = new WeakMap<object, Promise<void>>();

export function ensureIngestIdempotency(db: DB): Promise<void> {
  const key = db instanceof TenantSql ? db.inner : db;
  let p = ensured.get(key);
  if (!p) {
    p = migrate(db).catch((e) => {
      ensured.delete(key);
      throw e;
    });
    ensured.set(key, p);
  }
  return p;
}

async function migrate(db: DB): Promise<void> {
  if (db.dialect === 'sqlite') {
    const cols = (await db.all('PRAGMA table_info(llm_calls)')) as { name: string }[];
    if (cols.length > 0 && !cols.some((c) => c.name === 'event_id')) {
      try {
        await db.exec('ALTER TABLE llm_calls ADD COLUMN event_id TEXT');
      } catch (e) {
        // 다른 프로세스가 먼저 마이그레이션한 경우
        if (!/duplicate column/i.test((e as Error).message)) throw e;
      }
    }
    await db.exec(`
      CREATE TABLE IF NOT EXISTS ingest_event_keys (
        tenant_id  TEXT NOT NULL,
        event_id   TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (tenant_id, event_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_calls_tenant_event
        ON llm_calls (tenant_id, event_id) WHERE event_id IS NOT NULL;
      INSERT INTO ingest_event_keys(tenant_id, event_id)
        SELECT tenant_id, event_id FROM llm_calls WHERE event_id IS NOT NULL
        ON CONFLICT(tenant_id, event_id) DO NOTHING;
    `);
    return;
  }

  await db.tx(async (t) => {
    // 서버리스 인스턴스가 동시에 첫 수집을 받아도 DDL이 경합하지 않게 한다
    await t.run("SELECT pg_advisory_xact_lock(hashtext('marginproof_ingest_idempotency'))");
    await t.exec(`
    ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS event_id TEXT;
    CREATE TABLE IF NOT EXISTS ingest_event_keys (
      tenant_id  TEXT NOT NULL,
      event_id   TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, event_id)
    );
    INSERT INTO ingest_event_keys(tenant_id, event_id)
      SELECT tenant_id, event_id FROM llm_calls WHERE event_id IS NOT NULL
      ON CONFLICT(tenant_id, event_id) DO NOTHING;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_calls_tenant_event_started
      ON llm_calls (tenant_id, event_id, started_at) WHERE event_id IS NOT NULL;
    `);
  });
}

/**
 * 단가 정밀도: milli($0.001/M) → micro($0.000001/M) 컬럼 추가 + 기존 값 ×1000 백필.
 * 읽기 전용 데모 DB에서는 ALTER가 실패할 수 있는데, 그때는 읽는 쪽이 milli×1000으로
 * 폴백하므로 조용히 넘어간다(새로 빌드한 데모 DB는 001_init에 micro 컬럼이 있다).
 */
const priceEnsured = new WeakMap<object, Promise<void>>();
const PRICE_COLS = ['input', 'output', 'cached_input', 'cache_write'] as const;

export function ensurePricePrecision(db: DB): Promise<void> {
  const key = db instanceof TenantSql ? db.inner : db;
  let p = priceEnsured.get(key);
  if (!p) {
    p = migratePrices(db).catch(() => {
      /* 읽기 전용 등 — milli 폴백으로 읽는다 */
    });
    priceEnsured.set(key, p);
  }
  return p;
}

async function migratePrices(db: DB): Promise<void> {
  if (db.dialect === 'sqlite') {
    const cols = (await db.all('PRAGMA table_info(model_pricing)')) as { name: string }[];
    if (cols.length === 0) return;
    for (const c of PRICE_COLS) {
      if (!cols.some((x) => x.name === `${c}_micro`)) {
        try {
          await db.exec(`ALTER TABLE model_pricing ADD COLUMN ${c}_micro INTEGER`);
        } catch (e) {
          if (!/duplicate column/i.test((e as Error).message)) throw e;
        }
      }
    }
  } else {
    for (const c of PRICE_COLS) {
      await db.exec(`ALTER TABLE model_pricing ADD COLUMN IF NOT EXISTS ${c}_micro BIGINT`);
    }
  }
  for (const c of PRICE_COLS) {
    await db.run(
      `UPDATE model_pricing SET ${c}_micro = ${c}_milli * 1000 WHERE ${c}_micro IS NULL AND ${c}_milli IS NOT NULL`,
    );
  }
}

/**
 * 호출 횟수 카운터(rate_limits) — PostgreSQL 배포에서 인스턴스 사이 한도 공유용.
 * 기존 DB에도 첫 호출 때 만든다. SQLite에서는 메모리 카운터를 쓰므로 보통 안 생기지만,
 * 같은 코드 경로(테스트 등)에서도 동작하게 양쪽 다 만든다.
 */
const rateEnsured = new WeakMap<object, Promise<void>>();

export function ensureRateLimits(db: DB): Promise<void> {
  const key = db instanceof TenantSql ? db.inner : db;
  let p = rateEnsured.get(key);
  if (!p) {
    p = db
      .exec(
        db.dialect === 'sqlite'
          ? `CREATE TABLE IF NOT EXISTS rate_limits (
               key TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (key, window_start))`
          : `CREATE TABLE IF NOT EXISTS rate_limits (
               key TEXT NOT NULL, window_start BIGINT NOT NULL, count BIGINT NOT NULL DEFAULT 0,
               PRIMARY KEY (key, window_start))`,
      )
      .catch((e) => {
        rateEnsured.delete(key);
        throw e;
      });
    rateEnsured.set(key, p);
  }
  return p;
}
