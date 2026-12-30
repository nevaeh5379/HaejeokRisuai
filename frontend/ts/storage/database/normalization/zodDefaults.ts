import { z } from "zod";

export function defaultString(value = "") {
  return z.string().default(value);
}

export function defaultNumber(value: number) {
  return z.number().default(value);
}

export function defaultBoolean(value: boolean) {
  return z.boolean().default(value);
}

export function optionalString() {
  return z.string().optional();
}

export function optionalBoolean() {
  return z.boolean().optional();
}

export function defaultLooseObject<T extends z.ZodRawShape>(entries: T) {
  const schema = z.strictObject(entries);
  return schema.default(() => schema.parse({}));
}

export function defaultPicklist<
  const TOptions extends readonly [
    string | number | bigint,
    ...(string | number | bigint)[],
  ],
>(options: TOptions, value: TOptions[number]) {
  return z.literal(options).default(value);
}

export function defaultArray<T extends z.ZodType>(item: T) {
  return z.array(item).default(() => []);
}

export function defaultStringArray() {
  return defaultArray(z.string());
}

type ParsedDefaults<TEntries extends z.ZodRawShape> = z.infer<
  z.ZodObject<TEntries>
>;

export function parseDefaults<const TEntries extends z.ZodRawShape>(
  entries: TEntries,
  input: unknown,
): ParsedDefaults<TEntries> {
  return z.strictObject(entries).parse(input);
}

export function mergeDefaults<const TEntries extends z.ZodRawShape>(
  entries: TEntries,
  input: unknown,
): ParsedDefaults<TEntries> {
  const schema = z.strictObject(entries);
  return schema.default(() => schema.parse({})).parse(input);
}
