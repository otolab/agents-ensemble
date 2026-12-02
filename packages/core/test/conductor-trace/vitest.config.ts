import { defineConfig } from 'vitest/config';

// Explicit local invocation only; CI integration is a separate decision.
export default defineConfig({
  test: {
    include: ['test/conductor-trace/trace-replay.test.ts'],
    testTimeout: 60_000,
  },
});
