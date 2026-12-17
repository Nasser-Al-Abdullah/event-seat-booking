import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // All test files share one running stack and one database: run them one at a time.
    fileParallelism: false,
    // One line per test with a pass or fail mark.
    reporters: ['verbose'],
  },
});
