/** 데모 세션 오버레이 — 읽기 전용 배포에서 방문자별 임시 복사본에만 쓰는지 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeCached,
  demoOverlayEnabled,
  getDb,
  getDemoDb,
  getDemoDbForWrite,
  validDemoSessionId,
} from '../src/client';
import { SqliteSql } from '../src/sql';

const ENV_KEYS = [
  'DATABASE_URL',
  'VERCEL',
  'MARGINPROOF_DB_READONLY',
  'MARGINPROOF_DB_PATH',
  'MARGINPROOF_DEMO_OVERLAY',
  'MARGINPROOF_DEMO_TMPDIR',
] as const;
const saved = new Map<string, string | undefined>();
let dir = '';

beforeEach(async () => {
  for (const k of ENV_KEYS) saved.set(k, process.env[k]);
  dir = mkdtempSync(join(tmpdir(), 'mp-overlay-'));
  const basePath = join(dir, 'base.db');
  const base = SqliteSql.open(basePath);
  await base.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t (v) VALUES ('원본');");
  await base.close();
  process.env.MARGINPROOF_DB_PATH = basePath;
  process.env.MARGINPROOF_DEMO_TMPDIR = join(dir, 'sessions');
  process.env.MARGINPROOF_DEMO_OVERLAY = '1';
  delete process.env.DATABASE_URL;
  delete process.env.VERCEL;
  delete process.env.MARGINPROOF_DB_READONLY;
});

afterEach(async () => {
  await closeCached();
  for (const k of ENV_KEYS) {
    const v = saved.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

const values = async (db: Awaited<ReturnType<typeof getDb>>) =>
  (await db.all<{ v: string }>('SELECT v FROM t ORDER BY id')).map((r) => r.v);

describe('데모 세션 오버레이', () => {
  it('세션마다 복사본이 격리되고 원본은 바뀌지 않는다', async () => {
    const a = await getDemoDbForWrite('session-aaaa');
    await a.run("INSERT INTO t (v) VALUES ('A의 변경')");
    const b = await getDemoDbForWrite('session-bbbb');
    await b.run("INSERT INTO t (v) VALUES ('B의 변경')");

    expect(await values(await getDemoDb('session-aaaa'))).toEqual(['원본', 'A의 변경']);
    expect(await values(await getDemoDb('session-bbbb'))).toEqual(['원본', 'B의 변경']);
    expect(await values(await getDb())).toEqual(['원본']);
    // 복사본을 만들지 않은 세션의 읽기는 원본
    expect(await values(await getDemoDb('session-cccc'))).toEqual(['원본']);
    expect(existsSync(join(dir, 'sessions', 'session-cccc.db'))).toBe(false);
  });

  it('읽기 전용 원본에서도 복사본 쓰기가 된다', async () => {
    process.env.MARGINPROOF_DB_READONLY = '1';
    await closeCached();
    const a = await getDemoDbForWrite('session-aaaa');
    await a.run("INSERT INTO t (v) VALUES ('저장됨')");
    expect(await values(await getDemoDb('session-aaaa'))).toEqual(['원본', '저장됨']);
  });

  it('세션 상한을 넘으면 오래된 복사본부터 지운다', async () => {
    for (const id of ['session-0001', 'session-0002', 'session-0003', 'session-0004', 'session-0005']) {
      const db = await getDemoDbForWrite(id);
      await db.run('INSERT INTO t (v) VALUES (?)', [id]);
    }
    const files = readdirSync(join(dir, 'sessions')).filter((f) => f.endsWith('.db'));
    expect(files).toHaveLength(4);
    expect(files).not.toContain('session-0001.db');
    // 지워진 세션은 원본으로 돌아간다
    expect(await values(await getDemoDb('session-0001'))).toEqual(['원본']);
  });

  it('잘못된 세션 id는 거부하고, 끄면 원본을 그대로 쓴다', async () => {
    expect(validDemoSessionId('../etc/passwd')).toBe(false);
    expect(validDemoSessionId('session-aaaa')).toBe(true);
    await expect(getDemoDbForWrite('../evil')).rejects.toThrow();

    process.env.MARGINPROOF_DEMO_OVERLAY = '0';
    expect(demoOverlayEnabled()).toBe(false);
    expect(await getDemoDbForWrite('session-aaaa')).toBe(await getDb());

    process.env.MARGINPROOF_DEMO_OVERLAY = '1';
    process.env.DATABASE_URL = 'postgresql://example.invalid/db';
    expect(demoOverlayEnabled()).toBe(false);
  });
});
