// @vitest-environment node
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import { noDisguisedJsonValueRule } from "../../tooling/eslint/noDisguisedJsonValue.ts";

function lintSnippet(code: string) {
  const linter = new Linter({ configType: "flat" });
  return linter.verify(
    code,
    [
      {
        files: ["**/*.ts"],
        languageOptions: {
          parser: tseslint.parser,
        },
        plugins: {
          local: {
            rules: {
              "no-disguised-json-value": noDisguisedJsonValueRule,
            },
          },
        },
        rules: {
          "local/no-disguised-json-value": "error",
        },
      },
    ],
    "snippet.ts",
  );
}

describe("local/no-disguised-json-value", () => {
  it("flags direct recursive JsonValue aliases and z.lazy JSON catch-all unions", () => {
    const messages = lintSnippet(`
      import { z } from "zod";
      type SubmodelBodyValue =
        | string
        | number
        | boolean
        | null
        | SubmodelBodyValue[]
        | { [key: string]: SubmodelBodyValue };
      const schema: z.ZodType<SubmodelBodyValue> = z.lazy(() =>
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.null(),
          z.array(schema),
          z.record(z.string(), schema),
        ]),
      );
    `);
    expect(messages).toHaveLength(2);
    expect(messages.every((m) => m.ruleId === "local/no-disguised-json-value")).toBe(true);
  });

  it("allows concrete non-recursive scalar unions and structured recursive schemas", () => {
    const messages = lintSnippet(`
      import { z } from "zod";
      type ScalarValue = string | number | boolean | null;
      type SchemaNode = {
        type?: string;
        properties?: Record<string, SchemaNode>;
        items?: SchemaNode;
      };
      const nodeSchema: z.ZodType<SchemaNode> = z.lazy(() =>
        z.strictObject({
          type: z.string().optional(),
          properties: z.record(z.string(), nodeSchema).optional(),
          items: nodeSchema.optional(),
        }),
      );
    `);
    expect(messages).toHaveLength(0);
  });
});
