export type JsonPrimitive = null | boolean | number | string;

export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type JsonRecord = { [key: string]: JsonValue | undefined };

export type SqlBindValue =
  | string
  | number
  | boolean
  | bigint
  | Uint8Array
  | null;
