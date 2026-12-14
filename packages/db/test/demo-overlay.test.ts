/** 데모 세션 오버레이 — 읽기 전용 배포에서 방문자별 임시 복사본에만 쓰는지 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeCached,
  DEMO_COPY_CREATE_WINDOW_MS,
  DemoSessionLimitError,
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

  it('상한 정리(LRU)는 마지막 사용이 오래된 복사본부터 지운다', async () => {
    const t0 = 1_700_000_000_000;
    for (const [i, id] of ['session-0001', 'session-0002', 'session-0003', 'session-0004'].entries()) {
      const db = await getDemoDbForWrite(id, { now: t0 + i * 1000 });
      await db.run('INSERT INTO t (v) VALUES (?)', [id]);
    }
    // 가장 먼저 만든 0001을 읽어 마지막 사용 시각을 갱신하면 0002가 LRU가 된다
    expect(await values(await getDemoDb('session-0001', t0 + 10_000))).toEqual(['원본', 'session-0001']);
    const fifth = await getDemoDbForWrite('session-0005', { now: t0 + 11_000 });
    await fifth.run("INSERT INTO t (v) VALUES ('session-0005')");

    const files = readdirSync(join(dir, 'sessions')).filter((f) => f.endsWith('.db'));
    expect(files.sort()).toEqual([
      'session-0001.db',
      'session-0003.db',
      'session-0004.db',
      'session-0005.db',
    ]);
    expect(await values(await getDemoDb('session-0001', t0 + 12_000))).toEqual(['원본', 'session-0001']);
    expect(await values(await getDemoDb('session-0002', t0 + 12_000))).toEqual(['원본']);
  });

  it('한 IP가 쿠키를 바꿔 가며 10번 저장해도 다른 방문자의 복사본은 남는다', async () => {
    const t0 = 1_700_000_000_000;
    const victim = await getDemoDbForWrite('victim-aaaa', { ip: '203.0.113.1', now: t0 });
    await victim.run("INSERT INTO t (v) VALUES ('피해자 변경')");

    // 공격자 IP는 10분에 새 복사본 3개까지만 — 4번째부터는 제한 오류이고,
    // 막힌 시도가 기존 복사본(피해자 포함)을 지우지 않는다
    let created = 0;
    let blocked = 0;
    for (let i = 0; i < 10; i++) {
      try {
        const db = await getDemoDbForWrite(`attacker-${String(i).padStart(4, '0')}`, {
          ip: '198.51.100.9',
          now: t0 + (i + 1) * 1000,
        });
        await db.run("INSERT INTO t (v) VALUES ('공격자 변경')");
        created++;
      } catch (e) {
        expect(e).toBeInstanceOf(DemoSessionLimitError);
        expect((e as DemoSessionLimitError).retryAfterSec).toBeGreaterThan(0);
        blocked++;
      }
    }
    expect(created).toBe(3);
    expect(blocked).toBe(7);
    expect(await values(await getDemoDb('victim-aaaa', t0 + 20_000))).toEqual(['원본', '피해자 변경']);

    // 이미 있는 복사본의 쓰기는 제한과 무관하다
    const again = await getDemoDbForWrite('attacker-0000', { ip: '198.51.100.9', now: t0 + 21_000 });
    await again.run("INSERT INTO t (v) VALUES ('또 저장')");
    expect(await values(await getDemoDb('attacker-0000', t0 + 22_000))).toContain('또 저장');

    // 10분이 지나면 다시 만들 수 있다(피해자를 최근 사용으로 갱신해 둔다)
    await getDemoDb('victim-aaaa', t0 + DEMO_COPY_CREATE_WINDOW_MS);
    const later = await getDemoDbForWrite('attacker-late', {
      ip: '198.51.100.9',
      now: t0 + DEMO_COPY_CREATE_WINDOW_MS + 1000,
    });
    await later.run("INSERT INTO t (v) VALUES ('나중 변경')");
    expect(await values(await getDemoDb('victim-aaaa', t0 + DEMO_COPY_CREATE_WINDOW_MS + 2000))).toEqual([
      '원본',
      '피해자 변경',
    ]);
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
