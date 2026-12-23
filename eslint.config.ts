import js from "@eslint/js";
import eslintComments from "@eslint-community/eslint-plugin-eslint-comments";
import sonarjs from "eslint-plugin-sonarjs";
import svelte from "eslint-plugin-svelte";
import tsdoc from "eslint-plugin-tsdoc";
import globals from "globals";
import tseslint from "typescript-eslint";
import { defineConfig, globalIgnores } from "eslint/config";
import svelteConfig from "./svelte.config.js";

const TYPE_CHECKED_PROJECTS = [
  "./tsconfig.json",
  "./tsconfig.node.json",
  "./shared/protocol/tsconfig.json",
  "./shared/storage/tsconfig.json",
  "./shared/backup/tsconfig.json",
  "./frontend/api/remote/tsconfig.json",
  "./backend/runtimes/node/tsconfig.server.json",
];

const STRICT_TYPE_AWARE_RULES = {
  "@typescript-eslint/no-floating-promises": "error",
  "@typescript-eslint/no-misused-promises": "error",
  "@typescript-eslint/no-unsafe-argument": "error",
  "@typescript-eslint/no-unsafe-assignment": "error",
  "@typescript-eslint/no-unsafe-call": "error",
  "@typescript-eslint/no-unsafe-member-access": "error",
  "@typescript-eslint/no-unsafe-return": "error",
  "@typescript-eslint/no-unnecessary-condition": "error",
  "@typescript-eslint/only-throw-error": "error",
  "@typescript-eslint/require-await": "error",
} as const;

export default defineConfig([
  globalIgnores([
    // Build outputs and generated native projects.
    "**/dist/",
    "dist-*/",
    "**/build/",
    "**/.tsbuild/",
    "src-tauri/target/",
    "src-tauri/gen/",
    "android/.gradle/",
    "android/.cxx/",
    "android/capacitor-cordova-android-plugins/",
    "android/app/src/main/assets/",
    // Local data, caches, worktrees, and test reports.
    ".codegraph/",
    ".pnpm-store/",
    ".risuai/",
    ".tauri/",
    "**/.wrangler/",
    ".worktree/",
    "save/",
    "logs/",
    "coverage/",
    "test-results/",
    "playwright-report/",
    "blob-report/",
    "playwright/.cache/",
    "android-e2e/artifacts/",
    // Generated API documentation.
    "docs/api/",
    "docs/api-backup/",
    // External plugins and bundled third-party translation assets.
    "xplugin/",
    "src-others/",
    "frontend/paraglide/",
    "public/assets/bergamot-translator-worker.js",
    "public/assets/translator-worker.js",
    "vite.config.*.timestamp-*",
  ]),
  {
    files: ["**/*.{js,mjs,cjs,ts,mts,cts}"],
    plugins: { js },
    extends: ["js/recommended"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      curly: ["error", "multi-line"],
    },
  },
  tseslint.configs.recommended,
  ...svelte.configs.recommended,
  {
    files: ["**/*.{ts,mts,cts}"],
    ignores: [
      "android-e2e/**",
      "e2e/**",
      "tests/**",
      "scripts/**",
      "tooling/**",
      "backend/runtimes/node/scripts/**",
      "capacitor.config.ts",
      "shared/chat/index.ts",
      "eslint.config.ts",
      "playwright.config.ts",
      "vitest.config.ts",
      "vitest.setup.ts",
    ],
    languageOptions: {
      parserOptions: {
        project: TYPE_CHECKED_PROJECTS,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".svelte"],
      },
    },
    rules: STRICT_TYPE_AWARE_RULES,
  },
  {
    files: ["**/*.svelte", "**/*.svelte.{ts,mts,cts}"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        project: TYPE_CHECKED_PROJECTS,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".svelte"],
        parser: tseslint.parser,
        svelteConfig,
      },
    },
    rules: {
      curly: ["error", "multi-line"],
      ...STRICT_TYPE_AWARE_RULES,
    },
  },
  {
    files: ["**/*.{ts,mts,cts,svelte}"],
    plugins: {
      "@eslint-community/eslint-comments": eslintComments,
      sonarjs,
      tsdoc,
    },
    rules: {
      "tsdoc/syntax": "warn",
      "@eslint-community/eslint-comments/no-use": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "never" },
      ],
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-useless-catch": "error",
      "no-nested-ternary": "error",
      "no-else-return": "error",
      "no-param-reassign": "error",
      complexity: ["error", 10],
      "max-depth": ["error", 3],
      "max-params": ["error", 4],
      "max-lines-per-function": [
        "error",
        { max: 60, skipBlankLines: true, skipComments: true },
      ],
      "max-lines": [
        "error",
        { max: 800, skipBlankLines: true, skipComments: true },
      ],
      "sonarjs/cognitive-complexity": ["error", 12],
      "sonarjs/no-duplicated-branches": "error",
      "sonarjs/no-identical-functions": "error",
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "valibot",
              message:
                "Use `zod` (`import { z } from 'zod'`) instead of `valibot` so runtime validation is unified on a single library.",
            },
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        {
          object: "z",
          property: "custom",
          message:
            "Avoid z.custom. Define a concrete z.object/z.enum/z.union schema instead of using z.custom as a disguised type assertion.",
        },
        {
          object: "Object",
          property: "assign",
          message:
            "Avoid Object.assign. It can bypass types and mutate readonly properties; use object spread ({ ...a, ...b }) or schema parsing instead.",
        },
        {
          object: "Object",
          property: "create",
          message:
            "Avoid Object.create, which returns any in TypeScript. Use an object literal or Map instead.",
        },
        {
          object: "Object",
          property: "defineProperty",
          message:
            "Avoid Object.defineProperty, which bypasses the type system. Use regular property declarations instead.",
        },
        {
          object: "Object",
          property: "defineProperties",
          message:
            "Avoid Object.defineProperties, which bypasses the type system.",
        },
        {
          object: "Object",
          property: "setPrototypeOf",
          message: "Avoid mutating prototypes with Object.setPrototypeOf.",
        },
        {
          object: "Reflect",
          property: "get",
          message:
            "Avoid Reflect.get, which returns any and bypasses type checking.",
        },
        {
          object: "Reflect",
          property: "set",
          message:
            "Avoid Reflect.set, which bypasses type checking and readonly constraints.",
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          // Block excessive/unchecked type predicate guards (`x is T`).
          selector: "TSTypePredicate",
          message:
            "Avoid type predicates (`x is T`). Return a parsed/narrowed value (e.g. `T | null`) or validate with a schema instead.",
        },
        {
          // Block Record<string, unknown>, Record<PropertyKey, unknown>, etc.
          selector:
            "TSTypeReference[typeName.name='Record'] > TSTypeParameterInstantiation > TSUnknownKeyword",
          message:
            "Avoid Record<*, unknown>. Define a concrete interface/type, schema, or use a dedicated JSON type.",
        },
        {
          // Block bypassing via { [key: string]: unknown } index signatures.
          selector: "TSIndexSignature > TSTypeAnnotation > TSUnknownKeyword",
          message:
            "Avoid [key: string]: unknown. Define explicit property types or use a dedicated JSON type.",
        },
        {
          // Block bypassing via Map<string, unknown>.
          selector:
            "TSTypeReference[typeName.name='Map'] > TSTypeParameterInstantiation > TSUnknownKeyword:last-child",
          message: "Avoid Map<*, unknown>. Specify a concrete value type.",
        },
        {
          // Block unchecked generic overload casts (`function cast<T>(x: unknown): T; function cast(x: unknown): unknown { ... }`).
          selector: "TSDeclareFunction[typeParameters][declare!=true]",
          message:
            "Avoid generic function overload declarations, which can smuggle unchecked type casts. Use concrete types or Zod schemas instead.",
        },
        {
          // Block indirect `any` smuggling via ReturnType<typeof JSON.parse>.
          selector:
            "TSTypeReference[typeName.name='ReturnType'] TSTypeQuery > TSQualifiedName[left.name='JSON'][right.name='parse']",
          message:
            "Avoid ReturnType<typeof JSON.parse>, which resolves to `any`. Define a concrete interface/type or Zod schema instead.",
        },
        {
          // Block overuse of unknown[] and Array<unknown>.
          selector:
            "TSArrayType > TSUnknownKeyword, TSTypeReference[typeName.name='Array'] > TSTypeParameterInstantiation > TSUnknownKeyword",
          message:
            "Avoid unknown[] and Array<unknown>. Define a concrete element type.",
        },
      ],
    },
  },
]);
