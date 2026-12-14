import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

// Web unit tests: pure lib logic (jsdom available for component tests). Path aliases match
// tsconfig (@/* → src, @app/* → app).
export default defineConfig({
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}", "app/**/*.test.{ts,tsx}"] },
  resolve: { alias: { "@": resolve(__dirname, "src"), "@app": resolve(__dirname, "app") } },
});
