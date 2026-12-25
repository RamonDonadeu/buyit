import { defineConfig } from 'vitest/config';

// Unit tests cover the pure state machines and the session handling of lib/api.ts, which mocks
// React Native (no runtime needed).
export default defineConfig({
  test: {
    include: ['src/lib/**/*.test.ts'],
    environment: 'node',
  },
});
