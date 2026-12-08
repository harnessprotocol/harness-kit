import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // functions/ has no package of its own; its tests run with core's pipeline.
    include: [
      "__tests__/**/*.test.ts",
      "../../functions/__tests__/**/*.test.ts",
      "../../scripts/__tests__/**/*.test.ts",
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'clover'],
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts', '**/__tests__/**', '**/*.d.ts'],
    },
  },
});
