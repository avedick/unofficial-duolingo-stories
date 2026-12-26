import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["convex/**/*.test.ts"],
    environment: "edge-runtime",
    testTimeout: 15_000,
    hookTimeout: 15_000,
    server: { deps: { inline: ["convex-test"] } },
  },
});
