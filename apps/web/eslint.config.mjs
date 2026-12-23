import js from "@eslint/js";
import vitest from "@vitest/eslint-plugin";
import prettier from "eslint-config-prettier/flat";
import tailwindcss from "eslint-plugin-tailwindcss";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import typescript from "typescript-eslint";

const TEST_FILES = ["**/*.test.ts", "**/*.test.tsx"];

/**
 * Files whose text all comes from `messages/`, so it can be translated. Add a
 * file once its text has moved there; a whole folder once all of it has.
 */
const TRANSLATED_FILES = [
  "features/settings/appearance-settings.tsx",
  "features/settings/categories.ts",
  "features/settings/settings-sidebar.tsx",
  "features/shell/section-nav.tsx",
  "features/shell/sections.ts",
];
const TEXT_PROPS =
  "/^(alt|aria-label|description|detail|hint|label|placeholder|title)$/";
/** Letters of any script: 保存 is as much a word as Save. */
const WORDS = "/\\p{L}/u";
const CHOICE = " > :matches(ConditionalExpression, LogicalExpression)";
const IN_MESSAGES =
  "Put text people see in messages/en.json, and read it with useTranslations.";

/** The Next.js client: browser code, Tailwind classes, vitest unit tests. */
export default defineConfig([
  globalIgnores([
    ".next/",
    // Other build outputs (`KAZUSA_DIST_DIR`, e.g. `.next-lab`), gitignored too.
    ".next-*/",
    "next-env.d.ts",
    "node_modules/",
    "test-results/",
    "**/*.tsbuildinfo",
  ]),

  js.configs.recommended,
  { languageOptions: { globals: { ...globals.browser, ...globals.node } } },

  typescript.configs.recommendedTypeChecked,
  {
    rules: {
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: false },
      ],
      "@typescript-eslint/require-await": "off",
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

  // eslint-plugin-tailwindcss config (Tailwind v4 reads the CSS entry file)
  {
    ...tailwindcss.configs.recommended,
    settings: {
      tailwindcss: {
        cssConfigPath: `${import.meta.dirname}/app/globals.css`,
      },
    },
  },

  // Keep ui/ generic on ui-sdk and features/ built only from ui/.
  {
    files: ["ui/**", "features/**", "app/**"],
    rules: {
      // Its fix rewrites leading-[1.4] as leading-1.4, a spacing multiple in v4.
      "tailwindcss/no-unnecessary-arbitrary-value": "off",
      // Existing ui/ and features/ intentionally use rounded-[1rem] etc.
      "tailwindcss/enforces-shorthand": "off",
    },
  },
  {
    files: ["ui/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/*", "@kazusa/*", "nuqs", "swr", "zustand"],
              message:
                "ui/ is a generic component library: it knows nothing about Kazusa or its data.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["features/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@ui-sdk/*"],
              message: "Build from ui/, which wraps ui-sdk in our look.",
            },
          ],
        },
      ],
    },
  },

  {
    files: TRANSLATED_FILES,
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          `JSXText[value=${WORDS}]`,
          `JSXAttribute[name.name=${TEXT_PROPS}] > Literal[value=${WORDS}]`,
          ...[
            ":matches(JSXElement, JSXFragment) > JSXExpressionContainer",
            `JSXAttribute[name.name=${TEXT_PROPS}] > JSXExpressionContainer`,
            `Property[key.name=${TEXT_PROPS}]`,
          ].flatMap((parent) =>
            // The text itself, or either side of a choice (`a ? "x" : "y"`).
            ["", CHOICE, CHOICE + CHOICE].flatMap((choice) => [
              `${parent}${choice} > Literal[value=${WORDS}]`,
              `${parent}${choice} > TemplateLiteral > TemplateElement[value.raw=${WORDS}]`,
            ]),
          ),
        ].map((selector) => ({ selector, message: IN_MESSAGES })),
      ],
    },
  },

  { files: TEST_FILES, ...vitest.configs.recommended },
  {
    files: TEST_FILES,
    rules: {
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/unbound-method": "off",
    },
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    ...typescript.configs.disableTypeChecked,
  },

  prettier,
]);
