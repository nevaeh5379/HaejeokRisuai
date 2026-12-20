import { createAllCbsEntries } from "./functions";
import { CbsRegistry } from "./registry";
import type { CBSRegisterArg } from "./types";

export {
  defaultCBSRegisterArg,
  type CBSDeprecatedInfo,
  type CBSRegisterArg,
  type CBSRegisterEntry,
  type matcherArg,
  type RegisterCallback,
  type RegisterCallbackResult,
} from "./types";

let defaultRegistry: CbsRegistry | null = null;

/**
 * Returns the shared `CbsRegistry` containing all built-in CBS functions.
 * 내장 CBS 함수가 모두 들어 있는 공용 `CbsRegistry`를 반환합니다.
 *
 * @returns Shared default registry instance. 공용 기본 레지스트리 인스턴스입니다.
 */
export function getDefaultCbsRegistry(): CbsRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new CbsRegistry(createAllCbsEntries());
  }
  return defaultRegistry;
}

/**
 * Registers all built-in CBS functions and doc-only entries using `arg`.
 * `arg`를 사용해 모든 내장 CBS 함수와 문서 전용 항목을 등록합니다.
 *
 * @param arg - Host callbacks and environment flags. 외부 콜백과 실행 환경 플래그입니다.
 */
export function registerCBS(arg: CBSRegisterArg): void {
  getDefaultCbsRegistry().registerAll(arg);
}
