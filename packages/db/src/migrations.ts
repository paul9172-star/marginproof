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
