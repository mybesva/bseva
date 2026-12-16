import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);
const repoRoot = path.resolve(templateRoot, "..");

export default defineConfig({
  root: templateRoot,
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
      // Same shared packages as vite.config.ts, so client modules that use them can be tested.
      "@bseva/locales": path.resolve(repoRoot, "packages/locales/src/index.ts"),
      "@bseva/config": path.resolve(repoRoot, "packages/config/src/index.ts"),
      "@bseva/types": path.resolve(repoRoot, "packages/types/src/index.ts"),
      "@bseva/validation": path.resolve(repoRoot, "packages/validation/src/index.ts"),
    },
  },
  // Client component tests (*.test.tsx) use the React 17+ JSX runtime, like Vite does.
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["server/**/*.test.ts", "server/**/*.spec.ts", "client/src/**/*.test.{ts,tsx}"],
  },
});
