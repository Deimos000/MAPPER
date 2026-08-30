import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Resolved from import.meta.url rather than node:path so the config type-checks
// without pulling @types/node into the dependency contract.
const srcDir = new URL('./src/', import.meta.url).pathname;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': srcDir.replace(/\/$/, ''),
    },
  },
  server: {
    port: 5173,
    open: false,
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    passWithNoTests: true,
  },
});
