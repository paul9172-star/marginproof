import { inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    dbPath: string;
  }
}
process.env.MARGINPROOF_DB_PATH = inject('dbPath');
delete process.env.DATABASE_URL;
delete process.env.VERCEL;
