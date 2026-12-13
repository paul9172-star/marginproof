/** 라우트 테스트용 임시 데모 DB(SQLite). 실제 .data 파일은 건드리지 않는다 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetDatabase } from '@marginproof/db';

let dir = '';
export async function setup({ provide }: { provide: (k: 'dbPath' | 'wsPath', v: string) => void }) {
  dir = mkdtempSync(join(tmpdir(), 'mp-web-'));
  const p = join(dir, 'web-test.db');
  await resetDatabase(p, null);
  provide('dbPath', p);
  provide('wsPath', join(dir, 'web-test-workspace.db'));
}
export function teardown() {
  if (dir) rmSync(dir, { recursive: true, force: true });
}
