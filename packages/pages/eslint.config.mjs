import js from "@eslint/js";
import vitest from "@vitest/eslint-plugin";
import prettier from "eslint-config-prettier/flat";
import { defineConfig, globalIgnores } from "eslint/config";
import typescript from "typescript-eslint";

const TEST_FILES = ["**/*.test.ts"];

/**
 * Layouts drawn by Kazusa's app and by other sites, on a server and in a
 * browser, so the package takes all it needs from its own imports.
 */
export default defineConfig([
  globalIgnores(["**/node_modules/**", "**/dist/**"]),

  js.configs.recommended,

  typescript.configs.recommendedTypeChecked,
  {
    rules: {
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: false },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  { files: TEST_FILES, ...vitest.configs.recommended },
  {
    files: ["**/*.{js,mjs,cjs}"],
    ...typescript.configs.disableTypeChecked,
  },

  prettier,
]);
