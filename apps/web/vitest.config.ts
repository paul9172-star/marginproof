import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('.', import.meta.url)),
      // Next 밖에서는 server-only 가드를 빈 모듈로
      'server-only': fileURLToPath(new URL('./test/server-only-stub.ts', import.meta.url)),
      // 요청 밖에서 라우트를 부르므로 쿠키는 테스트 저장소로
      'next/headers': fileURLToPath(new URL('./test/next-headers-stub.ts', import.meta.url)),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-env.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // 라우트가 같은 DB 연결(globalThis 캐시)을 쓰므로 파일을 순서대로
    fileParallelism: false,
  },
});
