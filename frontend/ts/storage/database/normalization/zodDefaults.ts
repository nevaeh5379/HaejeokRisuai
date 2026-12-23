import { z } from "zod";

export function defaultString(value = "") {
  return z.string().catch(value);
}

export function defaultNumber(value: number) {
  return z.number().catch(value);
}

export function defaultBoolean(value: boolean) {
  return z.boolean().catch(value);
}

export function optionalString() {
  return z.string().optional().catch(undefined);
}

export function optionalBoolean() {
  return z.boolean().optional().catch(undefined);
}

export function defaultLooseObject<T extends z.ZodRawShape>(entries: T) {
  const schema = z.looseObject(entries);
  return schema.catch(() => schema.parse({}));
}

export function defaultPicklist<
  const TOptions extends readonly [
    string | number | bigint,
    ...(string | number | bigint)[],
  ],
>(options: TOptions, value: TOptions[number]) {
  return z.literal(options).catch(value);
}

export function defaultArray<T extends z.ZodType>(item: T) {
  return z.array(item).catch(() => []);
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
  return z.object(entries).parse(input);
}

export function mergeDefaults<const TEntries extends z.ZodRawShape>(
  entries: TEntries,
  input: unknown,
): ParsedDefaults<TEntries> {
  const source =
    input !== null && typeof input === "object" && !Array.isArray(input)
      ? input
      : {};
  const result: ParsedDefaults<TEntries> = {
    ...source,
    ...parseDefaults(entries, source),
  };
  return result;
}
