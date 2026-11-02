import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    // Vendored Jobbie CLI tests run under node:test, not Vitest.
    exclude: ["**/node_modules/**", ".tools/**"],
    coverage: { reporter: ["text", "html"] },
  },
});
