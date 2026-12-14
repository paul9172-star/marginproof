/** 라우트 테스트용 임시 데모 DB(SQLite). 실제 .data 파일은 건드리지 않는다 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resetDatabase } from '@marginproof/db';

let dir = '';
export async function setup({ provide }: { provide: (k: 'dbPath' | 'wsPath', v: string) => void }) {
  // 데모 DB(약 92MB)를 파일마다 복사하므로, 작은 tmpfs인 /tmp에서는 공간이
  // 모자랄 수 있다 — gitignore된 .data 아래에 둔다(teardown에서 지운다)
  mkdirSync(join(process.cwd(), '.data'), { recursive: true });
  dir = mkdtempSync(join(process.cwd(), '.data', 'mp-web-'));
  const p = join(dir, 'web-test.db');
  await resetDatabase(p, null);
  provide('dbPath', p);
  provide('wsPath', join(dir, 'web-test-workspace.db'));
}
export function teardown() {
  if (dir) rmSync(dir, { recursive: true, force: true });
}
