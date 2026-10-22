import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".tools/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "job_tracker/**",
    // Local scratch scripts and backups (gitignored).
    "tmp/**",
  ]),
]);

export default eslintConfig;
