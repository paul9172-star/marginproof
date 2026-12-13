import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // 워크스페이스 패키지는 TS 소스 그대로 가져와 트랜스파일한다
  transpilePackages: ['@marginproof/core', '@marginproof/db', '@marginproof/ui', '@marginproof/demo-data'],
  // 네이티브 모듈은 번들하지 않는다
  serverExternalPackages: ['better-sqlite3', 'pg'],
  // 배포(Vercel) 시 데모 SQLite 파일을 서버리스 함수에 함께 싣는다(읽기 전용 데모)
  // URL.pathname은 한글 경로를 %인코딩한 채로 돌려준다 → fileURLToPath로 실제 경로로 변환
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  outputFileTracingIncludes: {
    '/**': [
      '../../.data/marginproof.db',
      '../../pnpm-workspace.yaml',
      '../../packages/db/sql/**',
      '../../docs/INTEGRATION.md',
      '../../docs/MY-DATA.md',
    ],
  },
  typedRoutes: false,
};

export default nextConfig;
