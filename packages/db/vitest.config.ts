import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 데모·워크스페이스 테스트가 같은 PostgreSQL(TEST_DATABASE_URL)을 초기화하므로 파일을 순서대로
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
