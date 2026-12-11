import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['apps/api/test/**/*.e2e-spec.ts'],
    setupFiles: ['apps/api/test/setup-e2e.ts'],
    fileParallelism: false, // suites use one Postgres
    testTimeout: 15_000, // argon2 + real DB
  },
});
