import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/env.ts', 'tests/runtime.ts'],
    environment: 'node',
    hookTimeout: 20000,
    testTimeout: 20000,
    pool: 'forks',
    poolOptions: {
      forks: { singleFork: true },
    },
  },
});
