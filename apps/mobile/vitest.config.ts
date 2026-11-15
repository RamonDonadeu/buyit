import { defineConfig } from 'vitest/config';

// Unit tests cover the pure state machines only (no React Native runtime needed).
export default defineConfig({
  test: {
    include: ['src/lib/machines/**/*.test.ts'],
    environment: 'node',
  },
});
