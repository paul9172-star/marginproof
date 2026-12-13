import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// 스모크(데모) + 내 워크스페이스 흐름.
// 기본: 테스트 전용 서버를 3100 포트에 띄우고, 워크스페이스는 .data/e2e-workspace.db를 쓴다
//       → 평소 쓰는 개발 서버(3000)·내 워크스페이스(.data/workspace.db)를 건드리지 않는다.
// 이미 띄운 서버로 돌리려면: E2E_BASE_URL=http://localhost:3000 (그 서버의 워크스페이스에 시험 데이터가 들어감)
const PORT = 3100;
const e2eWorkspace = fileURLToPath(new URL('../../.data/e2e-workspace.db', import.meta.url));

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  workers: 1,
  // 개발 서버는 화면을 처음 열 때 변환하느라 5초를 넘기기도 한다
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    ...(process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : {}),
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec next dev --port ${PORT}`,
        url: `http://localhost:${PORT}/overview`,
        reuseExistingServer: true,
        timeout: 180_000,
        env: { MARGINPROOF_WORKSPACE_DB_PATH: e2eWorkspace },
      },
});
