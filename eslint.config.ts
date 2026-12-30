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

const DOMAIN_TYPE_GUIDANCE =
  "Preserve the domain type. Parse external data once with Zod at the boundary. " +
  "Never use generic JSON types or helpers as untyped catch-alls, even for dynamic keys.";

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
            "Define a concrete Zod schema for external input. Pass typed internal values through without revalidating them.",
        },
        {
          object: "Object",
          property: "assign",
          message:
            "Use a typed object literal or object spread to preserve field types and avoid mutating readonly properties.",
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
          selector: "TSTypePredicate",
          message:
            "Return the narrowed value directly. Validate untrusted input once at the boundary with a concrete Zod schema.",
        },
        {
          selector:
            "TSTypeReference[typeName.name='Record'] > TSTypeParameterInstantiation > TSUnknownKeyword",
          message: `Define the record's keys and value types. ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          selector: "TSIndexSignature > TSTypeAnnotation > TSUnknownKeyword",
          message: `Declare known fields explicitly. For dynamic keys, specify the value type. ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          selector: "TSMappedType > TSUnknownKeyword",
          message: `Do not use mapped types to disguise Record<string, unknown> or unknown[]. ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          selector:
            "TSTypeReference[typeName.name='Map'] > TSTypeParameterInstantiation > TSUnknownKeyword:last-child",
          message: `Specify the map's value type. ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          // Block unchecked overload casts (generic or non-generic) whose implementation returns `unknown`.
          selector:
            "TSDeclareFunction[typeParameters][declare!=true], TSDeclareFunction[declare!=true] + FunctionDeclaration[returnType.typeAnnotation.type='TSUnknownKeyword'], ExportNamedDeclaration:has(> TSDeclareFunction[declare!=true]) + ExportNamedDeclaration:has(> FunctionDeclaration[returnType.typeAnnotation.type='TSUnknownKeyword'])",
          message:
            "Use a single typed implementation that preserves the relationship between input and output types.",
        },
        {
          // Block indirect `any` smuggling via ReturnType<typeof JSON.parse>.
          selector:
            "TSTypeReference[typeName.name='ReturnType'] TSTypeQuery > TSQualifiedName[left.name='JSON'][right.name='parse']",
          message:
            "ReturnType<typeof JSON.parse> resolves to `any`. Parse the input once with a concrete Zod schema and use its inferred type.",
        },
        {
          selector:
            "TSArrayType > TSUnknownKeyword, TSTypeReference[typeName.name=/^(Array|ReadonlyArray)$/] > TSTypeParameterInstantiation > TSUnknownKeyword",
          message: `Specify the array's element type. ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.object.name='z'][callee.property.name='looseObject']",
          message: `Do not use z.looseObject(). Declare all expected fields explicitly with z.strictObject(). ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.object.name='z'][callee.property.name='object']",
          message: `Do not use z.object(). Declare all expected fields explicitly with z.strictObject(). ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name='passthrough']",
          message: `Do not use .passthrough() to bypass z.strictObject(). Declare all expected fields explicitly with z.strictObject(). ${DOMAIN_TYPE_GUIDANCE}`,
        },
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name='catchall']",
          message: `Do not use .catchall() to bypass z.strictObject(). Declare all expected fields explicitly with z.strictObject(). ${DOMAIN_TYPE_GUIDANCE}`,
        },
      ],
    },
  },
]);
