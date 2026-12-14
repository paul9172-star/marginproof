import { copyFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expect, inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    dbPath: string;
    wsPath: string;
  }
}

// 테스트 파일마다 DB를 분리한다. 공유하면 실행 순서에 따라 다른 파일이 만든
// 워크스페이스·데모 데이터 변경이 새어 들어와 전제가 깨진다
// (예: workspace-routes가 워크스페이스를 만들면 웹훅 503 테스트가 실패).
// 데모 DB는 global-setup이 만든 원본을 파일별 복사본으로 쓰고,
// 워크스페이스 DB는 파일마다 없는 상태에서 시작한다.
const slug = basename(expect.getState().testPath ?? 'shared').replace(/[^a-z0-9]+/gi, '-');
const dir = join(dirname(inject('dbPath')), slug);
mkdirSync(dir, { recursive: true });
const dbPath = join(dir, 'web-test.db');
copyFileSync(inject('dbPath'), dbPath);
process.env.MARGINPROOF_DB_PATH = dbPath;
process.env.MARGINPROOF_WORKSPACE_DB_PATH = join(dir, 'web-test-workspace.db');
// 개발용 고정 키(sandbox) — 운영 키(mp_live_)와 별개로, 설정했을 때만 받는다
process.env.MARGINPROOF_INGEST_KEY = 'mp_local_dev';
delete process.env.DATABASE_URL;
delete process.env.VERCEL;
