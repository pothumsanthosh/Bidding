import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'shared',
          globals: true,
          environment: 'node',
          include: ['packages/shared/src/__tests__/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'server',
          globals: true,
          environment: 'node',
          include: ['apps/server/src/__tests__/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'web',
          globals: true,
          environment: 'jsdom',
          include: ['apps/web/src/__tests__/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
