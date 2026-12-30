import { defineConfig } from "oxlint";
import { defineBretelles } from "./src/index.ts";
import { configureRules, oxlint } from "./src/adapters/oxlint.ts";
import plugin from "./bretelles/index.ts";

const configured = configureRules(
  {
    "style/padding-line-between-statements": {
      rule: [
        "error",
        {
          blankLine: "always",
          prev: "*",
          next: ["if", "for", "while", "switch", "try"],
        },
        {
          blankLine: "always",
          prev: ["if", "for", "while", "switch", "try"],
          next: "*",
        },
      ],
      guideline:
        "Leave one blank line around control flow. Keep related statements together and separate setup, guards, work and side effects.",
    },
    "unicorn/import-style": {
      rule: [
        "error",
        {
          extendDefaultStyles: false,
          checkDynamicImport: false,
          checkRequire: false,
          styles: {
            zod: {
              namespace: true,
            },
          },
        },
      ],
      guideline: 'Use a namespace import for Zod, for example `import * as z from "zod"`.',
    },
    "unicorn/no-abusive-eslint-disable": "error",
    "no-warning-comments": [
      "error",
      {
        location: "start",
        terms: ["oxlint-disable", "eslint-disable"],
      },
    ],
    "import/no-unassigned-import": "off",
    "import/default": "off",
    "unicorn/require-post-message-target-origin": "off",
    "eslint/no-underscore-dangle": "off",
    "typescript/no-misused-promises": "error",
    "typescript/return-await": ["error", "in-try-catch"],
    "typescript/only-throw-error": "error",
    "promise/always-return": [
      "warn",
      {
        ignoreLastCallback: true,
      },
    ],
    "promise/valid-params": "off",
    "typescript/switch-exhaustiveness-check": "error",
    "typescript/no-non-null-assertion": "warn",
    "typescript/consistent-type-imports": "warn",
    "typescript/consistent-return": "off",
    "typescript/prefer-for-of": "warn",
    "no-param-reassign": "warn",
    "prefer-template": "warn",
    "unicorn/filename-case": "warn",
    "oxc/bad-match-all-arg": "warn",
    "unicorn/prefer-string-starts-ends-with": "warn",
    "unicorn/no-new-array": "warn",
    "unicorn/no-useless-spread": "warn",
    "promise/no-callback-in-promise": "warn",
    "typescript/ban-ts-comment": "error",
    "eslint/no-new-func": "error",
    "typescript/restrict-template-expressions": [
      "error",
      {
        allow: [
          {
            from: "lib",
            name: ["Error", "URL", "URLSearchParams"],
          },
          {
            from: "package",
            package: "node",
            name: "URLSearchParams",
          },
        ],
      },
    ],
  },
  {
    plugins: [plugin],
    defaultSeverity: "error",
    review: ["bretelles/review-external-signature"],
  },
);

export default defineConfig({
  jsPlugins: [
    {
      name: "style",
      specifier: "@stylistic/eslint-plugin",
    },
    "./bretelles/index.ts",
  ],
  plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "promise"],
  categories: {
    correctness: "error",
    suspicious: "warn",
  },
  options: {
    typeAware: true,
    reportUnusedDisableDirectives: "error",
  },
  rules: configured.rules,
});

export const bretelles = defineBretelles({
  linters: [
    oxlint(configured, {
      denyWarnings: true,
      disableNestedConfig: true,
    }),
  ],
});
