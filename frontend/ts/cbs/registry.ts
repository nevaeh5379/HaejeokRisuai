import type { CbsEntry } from "./base";
import { CbsContext } from "./context";
import type { CBSRegisterArg } from "./types";

/**
 * Holds a list of CBS entries and registers them all at once.
 * CBS 항목 목록을 보관하고 한 번에 등록하는 레지스트리입니다.
 */
export class CbsRegistry {
  private readonly entries: CbsEntry[] = [];

  /**
   * Creates a registry, optionally starting with `initialEntries`.
   * 레지스트리를 생성하며, `initialEntries`가 주어지면 함께 추가합니다.
   *
   * @param initialEntries - Initial CBS entries to include. 처음부터 넣을 CBS 항목 목록입니다.
   */
  constructor(initialEntries: readonly CbsEntry[] = []) {
    this.addAll(initialEntries);
  }

  /**
   * Adds one CBS entry to this registry.
   * 레지스트리에 CBS 항목 하나를 추가합니다.
   *
   * @param entry - CBS entry to add. 추가할 CBS 항목입니다.
   * @returns This registry for chaining. 체이닝을 위해 현재 레지스트리를 반환합니다.
   */
  add(entry: CbsEntry): this {
    this.entries.push(entry);
    return this;
  }

  /**
   * Adds multiple CBS entries in order.
   * 여러 CBS 항목을 순서대로 추가합니다.
   *
   * @param entries - CBS entries to add. 추가할 CBS 항목 목록입니다.
   * @returns This registry for chaining. 체이닝을 위해 현재 레지스트리를 반환합니다.
   */
  addAll(entries: readonly CbsEntry[]): this {
    for (const entry of entries) {
      this.entries.push(entry);
    }
    return this;
  }

  /**
   * Returns all entries currently stored in this registry.
   * 현재 레지스트리에 들어 있는 모든 항목을 반환합니다.
   *
   * @returns Read-only list of CBS entries. 읽기 전용 CBS 항목 목록입니다.
   */
  getEntries(): readonly CbsEntry[] {
    return this.entries;
  }

  /**
   * Registers every entry in this registry by calling `arg.registerFunction`.
   * `arg.registerFunction`을 호출해 레지스트리의 모든 항목을 등록합니다.
   *
   * @param arg - Host callbacks and environment flags. 외부 콜백과 실행 환경 플래그입니다.
   */
  registerAll(arg: CBSRegisterArg): void {
    const ctx = new CbsContext(arg);
    for (const entry of this.entries) {
      void arg.registerFunction(entry.toRegisterEntry(ctx));
    }
  }
}
