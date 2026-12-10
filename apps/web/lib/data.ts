import 'server-only';
import { getDb } from '@marginproof/db';

/** 서버 컴포넌트·라우트 핸들러가 공유하는 DB 연결(SQLite 또는 DATABASE_URL의 PostgreSQL) */
export function db() {
  return getDb();
}

export const SERVICE_OPTIONS = [
  { slug: 'chatbot', name: '고객상담 챗봇' },
  { slug: 'resume', name: '자소서 첨삭 AI' },
  { slug: 'translate', name: '사내 문서 번역기' },
] as const;
