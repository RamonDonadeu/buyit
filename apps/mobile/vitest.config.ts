import { defineConfig } from 'vitest/config';

// Unit tests cover the state machines and the modules in lib that need no React Native runtime.
export default defineConfig({
  test: {
    include: ['src/lib/**/*.test.ts'],
    environment: 'node',
  },
});
