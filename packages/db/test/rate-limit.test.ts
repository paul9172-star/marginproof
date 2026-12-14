import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hitRateLimit, pruneRateLimits } from '../src/rate-limit';
import { SqliteSql } from '../src/sql';

describe('DB 호출 횟수 카운터', () => {
  it('핸들 2개(인스턴스 2개)가 같은 한도를 공유한다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-rate-'));
    const path = join(dir, 'shared.db');
    const a = SqliteSql.open(path);
    const b = SqliteSql.open(path);
    try {
      const windowStart = 1_700_000_040_000;
      expect(await hitRateLimit(a, 'ingest:1.2.3.4', windowStart)).toBe(1);
      expect(await hitRateLimit(b, 'ingest:1.2.3.4', windowStart)).toBe(2);
      expect(await hitRateLimit(a, 'ingest:1.2.3.4', windowStart)).toBe(3);
      // 다른 키·다른 창은 따로 센다
      expect(await hitRateLimit(b, 'ingest:5.6.7.8', windowStart)).toBe(1);
      expect(await hitRateLimit(b, 'ingest:1.2.3.4', windowStart + 60_000)).toBe(1);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('오래된 창 행을 정리한다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-rate-'));
    const db = SqliteSql.open(join(dir, 'prune.db'));
    try {
      const day = 24 * 60 * 60_000;
      await hitRateLimit(db, 'k', 1_000_000);
      await hitRateLimit(db, 'k', 1_000_000 + day);
      await pruneRateLimits(db, 1_000_000 + day);
      const rows = (await db.all('SELECT window_start FROM rate_limits')) as { window_start: number }[];
      expect(rows).toEqual([{ window_start: 1_000_000 + day }]);
    } finally {
      await db.close();
    }
  });
});
