/** DB 추상화 단위 테스트 — PG 서버 없이 확인할 수 있는 것들 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { closeCached, databaseUrl, dbPath, getDb } from '../src/client';
import { resetDatabase } from '../src/seed';
import { PgSql, parsePgTimestamp, SqliteSql, toKstIso, toPgPlaceholders } from '../src/sql';

describe('PG 변환 함수', () => {
  it('? → $n, 문자열 안의 ?는 그대로', () => {
    expect(toPgPlaceholders('SELECT * FROM t WHERE a = ? AND b = ?')).toBe(
      'SELECT * FROM t WHERE a = $1 AND b = $2',
    );
    expect(toPgPlaceholders("SELECT '?' AS q, x FROM t WHERE y = ?")).toBe(
      "SELECT '?' AS q, x FROM t WHERE y = $1",
    );
    expect(toPgPlaceholders("SELECT 'it''s ?' WHERE z = ?")).toBe("SELECT 'it''s ?' WHERE z = $1");
  });

  it('timestamptz 문자열 → KST ISO (SQLite에 저장한 모양과 같게)', () => {
    expect(toKstIso(parsePgTimestamp('2026-12-10 00:20:00+00'))).toBe('2026-12-10T09:20:00+09:00');
    expect(toKstIso(parsePgTimestamp('2026-12-10 09:20:00.123+09'))).toBe('2026-12-10T09:20:00+09:00');
    expect(toKstIso(parsePgTimestamp('2026-12-09 20:50:00-05:30'))).toBe('2026-12-10T11:20:00+09:00');
    expect(toKstIso(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01T00:00:00+09:00');
  });
});

/** 쿼리를 기록만 하는 가짜 pg Pool */
function fakePool(failOn?: RegExp) {
  const log: { q: string; params?: unknown[] }[] = [];
  const query = async (q: string, params?: unknown[]) => {
    log.push({ q, params });
    if (failOn?.test(q)) throw new Error('boom');
    return { rows: [{ id: '42' }], rowCount: 3 };
  };
  return {
    log,
    pool: {
      query,
      end: async () => {},
      connect: async () => ({ query, release: () => log.push({ q: 'RELEASE' }) }),
    },
  };
}

describe('PgSql(가짜 풀)', () => {
  it('insertId는 RETURNING id를 붙이고 숫자로 돌려준다 · run은 rowCount', async () => {
    const { log, pool } = fakePool();
    const db = new PgSql(pool);
    expect(await db.insertId('INSERT INTO t (a) VALUES (?)', [1])).toBe(42);
    expect(log[0]!.q).toBe('INSERT INTO t (a) VALUES ($1) RETURNING id');
    expect(await db.run('UPDATE t SET a = ?', [2])).toEqual({ changes: 3 });
  });

  it('tx: 성공하면 COMMIT, 실패하면 ROLLBACK, 어느 쪽이든 연결 반납', async () => {
    const ok = fakePool();
    await new PgSql(ok.pool).tx(async (t) => {
      await t.run('UPDATE t SET a = 1');
    });
    expect(ok.log.map((l) => l.q)).toEqual(['BEGIN', 'UPDATE t SET a = 1', 'COMMIT', 'RELEASE']);
    const bad = fakePool(/UPDATE/);
    await expect(new PgSql(bad.pool).tx((t) => t.run('UPDATE t SET a = 1'))).rejects.toThrow('boom');
    expect(bad.log.map((l) => l.q)).toEqual(['BEGIN', 'UPDATE t SET a = 1', 'ROLLBACK', 'RELEASE']);
  });

  it('insertMany: 자리표시자 상한(60,000) 안에서 묶어 보낸다', async () => {
    const { log, pool } = fakePool();
    const cols = Array.from({ length: 100 }, (_, i) => `c${i}`); // 100열 → 한 번에 600행
    const rows = Array.from({ length: 1500 }, (_, r) => cols.map((_, c) => r * 100 + c));
    await new PgSql(pool).insertMany('t', cols, rows);
    const inserts = log.filter((l) => l.q.startsWith('INSERT'));
    expect(inserts.map((l) => l.params!.length)).toEqual([60_000, 60_000, 30_000]);
    expect(inserts[2]!.q).toContain('$30000)');
    await new PgSql(pool).insertMany('t', cols, []); // 빈 배열은 아무것도 안 보낸다
    expect(log.filter((l) => l.q.startsWith('INSERT'))).toHaveLength(3);
  });
});

describe('SqliteSql 트랜잭션', () => {
  const mem = () => {
    const db = new SqliteSql(new Database(':memory:'));
    db.raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
    return db;
  };
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('중첩 tx는 같은 트랜잭션, 실패하면 전부 되돌린다', async () => {
    const db = mem();
    await expect(
      db.tx(async (t) => {
        await t.run("INSERT INTO t (v) VALUES ('a')");
        await t.tx(async (u) => {
          await u.run("INSERT INTO t (v) VALUES ('b')");
        });
        throw new Error('fail');
      }),
    ).rejects.toThrow('fail');
    expect(await db.all('SELECT * FROM t')).toHaveLength(0);
  });

  it('동시에 들어온 두 요청의 tx는 섞이지 않는다 — 한쪽 실패가 다른 쪽을 지우지 않음', async () => {
    const db = mem();
    const a = db.tx(async (t) => {
      await t.run("INSERT INTO t (v) VALUES ('A1')");
      await tick(); // 이 사이에 B가 끼어들려 한다
      throw new Error('A 실패');
    });
    const b = db.tx(async (t) => {
      await t.run("INSERT INTO t (v) VALUES ('B1')");
    });
    await expect(a).rejects.toThrow('A 실패');
    await b;
    expect((await db.all<{ v: string }>('SELECT v FROM t')).map((r) => r.v)).toEqual(['B1']);
  });
});

describe('client', () => {
  const saved = { ...process.env };
  afterEach(async () => {
    process.env = { ...saved };
    await closeCached().catch(() => {});
  });

  it('DATABASE_URL 공백은 없는 것으로 · MARGINPROOF_DB_PATH 우선', () => {
    process.env.DATABASE_URL = '  ';
    expect(databaseUrl()).toBeNull();
    process.env.MARGINPROOF_DB_PATH = '/tmp/x/y.db';
    expect(dbPath()).toBe('/tmp/x/y.db');
  });

  it('DB 파일이 없어 실패해도 기억하지 않는다 — 파일을 만들면 다음 호출은 성공', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-client-'));
    const p = join(dir, 'later.db');
    delete process.env.DATABASE_URL;
    process.env.MARGINPROOF_DB_PATH = p;
    await expect(getDb()).rejects.toThrow('데모 DB가 없습니다');
    await resetDatabase(p, null);
    const db = await getDb();
    expect(((await db.get('SELECT COUNT(*) AS n FROM services')) as { n: number }).n).toBe(3);
    await closeCached();
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
