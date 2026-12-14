import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ensureIngestIdempotency } from '../src/migrations';
import { SqliteSql } from '../src/sql';

describe('기존 DB 멱등성 마이그레이션', () => {
  it('event_id 없는 구버전 llm_calls에 컬럼·원장·유일 인덱스를 추가하고 재실행해도 안전하다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-migration-'));
    const db = SqliteSql.open(join(dir, 'old.db'));
    try {
      await db.exec(`
        CREATE TABLE llm_calls (
          id INTEGER PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          trace_uid TEXT NOT NULL,
          started_at TEXT NOT NULL,
          cost_usd_micros INTEGER NOT NULL
        );
        INSERT INTO llm_calls(tenant_id, trace_uid, started_at, cost_usd_micros)
        VALUES ('t1', 'old-trace', '2026-12-01T00:00:00+09:00', 123);
      `);

      await ensureIngestIdempotency(db);
      await ensureIngestIdempotency(db);

      const cols = (await db.all('PRAGMA table_info(llm_calls)')) as { name: string }[];
      expect(cols.map((c) => c.name)).toContain('event_id');
      expect(await db.get('SELECT trace_uid, event_id, cost_usd_micros FROM llm_calls')).toEqual({
        trace_uid: 'old-trace',
        event_id: null,
        cost_usd_micros: 123,
      });

      await db.run(
        `INSERT INTO llm_calls(event_id, tenant_id, trace_uid, started_at, cost_usd_micros)
         VALUES ('evt-1', 't1', 'new-trace', '2026-12-02T00:00:00+09:00', 456)`,
      );
      await expect(
        db.run(
          `INSERT INTO llm_calls(event_id, tenant_id, trace_uid, started_at, cost_usd_micros)
           VALUES ('evt-1', 't1', 'retry-trace', '2026-12-02T00:00:01+09:00', 456)`,
        ),
      ).rejects.toThrow(/UNIQUE/);
      // 다른 테넌트는 같은 event_id를 쓸 수 있다
      await db.run(
        `INSERT INTO llm_calls(event_id, tenant_id, trace_uid, started_at, cost_usd_micros)
         VALUES ('evt-1', 't2', 'other-trace', '2026-12-02T00:00:00+09:00', 456)`,
      );
    } finally {
      await db.close();
    }
  });
});
