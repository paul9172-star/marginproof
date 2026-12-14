import type { DB } from './client';
import { ensureRateLimits } from './migrations';

/**
 * DB 호출 횟수 카운터 — 서버리스 인스턴스가 여러 개여도 한도를 공유한다.
 * 고정 1분 창(window_start = 분 시작 epoch ms)마다 행 하나를 upsert로 센다.
 * SQLite·PostgreSQL 모두 ON CONFLICT … RETURNING을 지원해 같은 쿼리를 쓴다.
 */

/** (key, 창) 카운터를 1 올리고 올린 뒤 값을 돌려준다 */
export async function hitRateLimit(db: DB, key: string, windowStartMs: number): Promise<number> {
  await ensureRateLimits(db);
  const row = await db.get<{ count: number }>(
    `INSERT INTO rate_limits(key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(key, window_start) DO UPDATE SET count = rate_limits.count + 1
     RETURNING count`,
    [key, windowStartMs],
  );
  return Number(row?.count ?? 1);
}

/** 오래된 창 행 정리 — 호출 쪽이 확률적으로 부른다(하루 한 번꼴이면 충분) */
export async function pruneRateLimits(db: DB, beforeWindowStartMs: number): Promise<void> {
  await ensureRateLimits(db);
  await db.run('DELETE FROM rate_limits WHERE window_start < ?', [beforeWindowStartMs]);
}
