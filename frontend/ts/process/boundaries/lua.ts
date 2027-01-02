import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { z } from "zod";

/**
 * Raw callable handle retrieved from a Lua global environment.
 * Lua 전역 환경에서 조회한 원시 호출 가능 핸들.
 */
export type CachedLuaCallable = (
  ...args: Array<string | OpenAIChat[]>
) => unknown;

/**
 * Function signature exposed to the Lua scripting runtime.
 * Lua 스크립팅 런타임에 노출되는 함수 시그니처.
 */
export type LuaApiFunction = (...args: never[]) => unknown;

/**
 * Reads a Lua global function handle without using `z.function()` or type assertions.
 * `z.function()`이나 타입 단언 없이 Lua 전역 함수 핸들을 조회함.
 *
 * @param global - Lua engine global table. Lua 엔진 전역 테이블.
 * @param name - Lua global identifier. Lua 전역 식별자.
 * @returns Callable handle, or `null` when absent or not a function. 호출 가능 핸들 또는 없거나 함수가 아니면 `null`.
 */
export function readLuaCallable(
  global: { get(name: string): CachedLuaCallable | null | undefined },
  name: string,
): CachedLuaCallable | null {
  const value = global.get(name);
  return typeof value === "function" ? value : null;
}

/**
 * Invokes a Lua callable handle and validates its return value with a concrete Zod schema.
 * Lua 호출 가능 핸들을 실행하고 구체 Zod 스키마로 반환 값을 검증함.
 *
 * @param func - Validated Lua callable handle. 검증된 Lua 호출 가능 핸들.
 * @param args - Arguments forwarded to Lua. Lua로 전달할 인자 목록.
 * @param schema - Concrete Zod schema for the expected result. 기대 결과의 구체 Zod 스키마.
 * @returns Validated result, or `undefined` when validation fails. 검증된 결과 또는 실패 시 `undefined`.
 */
export async function invokeLuaCallableWithSchema<T>(
  func: CachedLuaCallable,
  args: Array<string | OpenAIChat[]>,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  const raw: unknown = await func(...args);
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
