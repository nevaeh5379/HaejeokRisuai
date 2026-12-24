import type { CbsEntry } from "./base";
import { CbsContext } from "./context";
import type { CBSRegisterArg } from "./types";

/**
 * Holds a list of CBS entries and registers them all at once.
 * CBS 항목 목록을 보관하고 한 번에 등록하는 레지스트리.
 */
export class CbsRegistry {
  private readonly entries: CbsEntry[] = [];

  /**
   * Creates a registry, optionally starting with `initialEntries`.
   * 레지스트리를 생성하며, `initialEntries`가 주어지면 함께 추가함.
   *
   * @param initialEntries - Initial CBS entries to include. 처음부터 넣을 CBS 항목 목록.
   */
  constructor(initialEntries: readonly CbsEntry[] = []) {
    this.addAll(initialEntries);
  }

  /**
   * Adds one CBS entry to this registry.
   * 레지스트리에 CBS 항목 하나를 추가함.
   *
   * @param entry - CBS entry to add. 추가할 CBS 항목.
   * @returns This registry for chaining. 체이닝용 현재 레지스트리.
   */
  add(entry: CbsEntry): this {
    this.entries.push(entry);
    return this;
  }

  /**
   * Adds multiple CBS entries in order.
   * 여러 CBS 항목을 순서대로 추가함.
   *
   * @param entries - CBS entries to add. 추가할 CBS 항목 목록.
   * @returns This registry for chaining. 체이닝용 현재 레지스트리.
   */
  addAll(entries: readonly CbsEntry[]): this {
    for (const entry of entries) {
      this.entries.push(entry);
    }
    return this;
  }

  /**
   * Returns all entries currently stored in this registry.
   * 현재 레지스트리에 들어 있는 모든 항목을 반환함.
   *
   * @returns Read-only list of CBS entries. 읽기 전용 CBS 항목 목록.
   */
  getEntries(): readonly CbsEntry[] {
    return this.entries;
  }

  /**
   * Registers every entry in this registry by calling `arg.registerFunction`.
   * `arg.registerFunction`을 호출해 레지스트리의 모든 항목을 등록함.
   *
   * @param arg - Host callbacks and environment flags. 외부 콜백과 실행 환경 플래그.
   */
  registerAll(arg: CBSRegisterArg): void {
    const ctx = new CbsContext(arg);
    for (const entry of this.entries) {
      void arg.registerFunction(entry.toRegisterEntry(ctx));
    }
  }
}
