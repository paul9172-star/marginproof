import { databaseUrl } from '../client';
import { redact, resetDatabase } from '../seed';

// 배포 빌드용: SQLite면 데모 파일을 새로 만들어 함수에 싣고, PostgreSQL(DATABASE_URL)이면 아무것도 지우지 않는다.
const url = databaseUrl();
if (url) {
  console.log(
    `✔ PostgreSQL 사용: ${redact(url)} — 빌드에서는 DB를 건드리지 않습니다(최초 1회 \`pnpm db:reset:pg\`).`,
  );
} else {
  const r = await resetDatabase();
  console.log(`✔ 데모 DB 생성: ${r.target} (${r.ms}ms)`);
}
