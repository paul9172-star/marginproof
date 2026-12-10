import { databaseUrl } from '../client';
import { redact, resetDatabase } from '../seed';

// PostgreSQL은 운영 데이터(규칙·PR 이력·수집 이벤트)가 쌓이는 곳이라 실수로 지우지 않도록 --force가 있어야만 초기화한다.
//   DATABASE_URL=... pnpm db:reset:pg      (= pnpm db:reset --force)
const url = databaseUrl();
if (url && !process.argv.includes('--force')) {
  console.error(
    `✖ DATABASE_URL(${redact(url)})이 설정되어 있습니다. PostgreSQL의 모든 테이블을 지우고 데모 데이터로 다시 채우려면:\n    pnpm db:reset:pg`,
  );
  process.exit(1);
}
const r = await resetDatabase();
console.log(
  `✔ 데모 DB 생성: ${r.target}\n  업무 ${r.data.traces.length.toLocaleString('ko-KR')}건 · 호출 ${r.data.calls.length.toLocaleString('ko-KR')}회 · 구독 ${r.data.subscriptions.length.toLocaleString('ko-KR')}건 (${r.ms}ms)`,
);
