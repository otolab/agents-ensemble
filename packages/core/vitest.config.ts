import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // runCase() in src/conductor/workspace-migration-isolated.test.ts sets this
    // only in the spawned child environment. Normal runs exclude the fixture;
    // the child runs only that fixture, avoiding recursive parent-suite launches.
    include: process.env.ENSEMBLE_WORKSPACE_MIGRATION_CHILD === '1'
      ? ['test/fixtures/workspace-migration-child.test.ts']
      : ['src/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/*.integration.test.ts',
      '**/*.e2e.test.ts',
      'test/integration/**',
      'test/e2e/**',
    ],
    testTimeout: 10_000,
  },
});
