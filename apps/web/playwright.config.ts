import { defineConfig } from '@playwright/test';

// 스모크 5개: 데모 진입·KPI 표시·드릴다운·시뮬·CSV
// 사전 준비: pnpm db:reset && (다른 터미널) pnpm dev   또는 CI에서 webServer 사용
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    viewport: { width: 1440, height: 900 },
    ...(process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : {}),
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'pnpm dev',
        url: 'http://localhost:3000/overview',
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
