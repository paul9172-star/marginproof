import { inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    dbPath: string;
    wsPath: string;
  }
}
process.env.MARGINPROOF_DB_PATH = inject('dbPath');
process.env.MARGINPROOF_WORKSPACE_DB_PATH = inject('wsPath');
// 개발용 고정 키(sandbox) — 운영 키(mp_live_)와 별개로, 설정했을 때만 받는다
process.env.MARGINPROOF_INGEST_KEY = 'mp_local_dev';
delete process.env.DATABASE_URL;
delete process.env.VERCEL;
