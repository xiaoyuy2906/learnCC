import js from "@eslint/js"
import globals from "globals"
import tseslint from "typescript-eslint"
import json from "@eslint/json"
import markdown from "@eslint/markdown"
import { defineConfig, globalIgnores } from "eslint/config"

export default defineConfig([
  // Skip build output and deps
  globalIgnores(["dist/", "node_modules/"]),

  // Plain JS files (like this config): no type info needed
  {
    files: ["**/*.{js,mjs,cjs}"],
    plugins: { js },
    extends: ["js/recommended"],
    languageOptions: { globals: globals.node }
  },

  // TS files: recommended rules + type-aware checks
  {
    files: ["**/*.{ts,mts,cts}"],
    plugins: { js },
    extends: ["js/recommended", tseslint.configs.recommended],
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true }
    },
    rules: {
      // Real bugs stay red (error)
      "@typescript-eslint/no-misused-promises": "error",
      // Cleanup only, shown yellow (warn)
      "@typescript-eslint/no-explicit-any": "warn",
      "no-useless-assignment": "warn",
      "no-useless-catch": "warn",
      "no-empty": "warn",
      "prefer-const": "warn",
      "preserve-caught-error": "warn",
      "@typescript-eslint/no-unused-vars": ["warn", {
        caughtErrors: "none",
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_"
      }]
    }
  },

  // JSON (tsconfig has comments, so it goes to JSONC)
  { files: ["**/*.json"], ignores: ["tsconfig.json"], plugins: { json }, language: "json/json", extends: ["json/recommended"] },
  { files: ["**/*.jsonc", "tsconfig.json"], plugins: { json }, language: "json/jsonc", extends: ["json/recommended"] },

  { files: ["**/*.md"], plugins: { markdown }, language: "markdown/gfm", extends: ["markdown/recommended"] }
])
