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
    "out/**",
    "dist/**",
    ".workers-dry-run/**",
    ".wrangler/**",
    "build/**",
    "next-env.d.ts",
    // Agent worktrees (other branches checked out inside this folder) are not this checkout's code.
    ".claude/**",
  ]),
]);

export default eslintConfig;
