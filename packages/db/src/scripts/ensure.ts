import { existsSync } from 'node:fs';
import { databaseUrl, dbPath } from '../client';
import { redact, resetDatabase } from '../seed';

// pnpm dev 전에 로컬 SQLite가 없을 때만 만든다. PostgreSQL(DATABASE_URL)은 자동으로 지우지 않는다.
const url = databaseUrl();
if (url) {
  console.log(`✔ PostgreSQL 사용: ${redact(url)} (데이터가 없으면 \`pnpm db:reset\`으로 시드하세요)`);
} else {
  const p = dbPath();
  if (existsSync(p)) {
    console.log(`✔ 데모 DB 사용: ${p}`);
  } else {
    const r = await resetDatabase(p);
    console.log(`✔ 데모 DB 생성: ${r.target} (${r.ms}ms)`);
  }
}
