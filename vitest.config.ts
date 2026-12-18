import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    // private/ holds non-public reference data and its tests; it is git-ignored and absent in public clones
    include: ['test/**/*.test.ts', 'private/test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
