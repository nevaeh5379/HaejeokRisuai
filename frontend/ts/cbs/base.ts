import type { CbsContext } from "./context";
import type {
  CBSDeprecatedInfo,
  CBSRegisterEntry,
  matcherArg,
  RegisterCallbackResult,
} from "./types";

/**
 * Base class for every item registered in CBS.
 * Both runnable CBS functions and doc-only syntax items extend this class.
 *
 * CBS에 등록되는 모든 항목의 기반 클래스입니다.
 * 실제 실행되는 CBS 함수와 문서 전용 문법 항목 모두 이 클래스를 상속합니다.
 */
export abstract class CbsEntry {
  abstract readonly name: string;
  readonly alias: readonly string[] = [];
  abstract readonly description: string;
  readonly deprecated?: CBSDeprecatedInfo;
  readonly internalOnly?: boolean;

  /**
   * Builds the entry object passed to `CBSRegisterArg.registerFunction`.
   * `CBSRegisterArg.registerFunction`에 넘길 등록 정보를 만듭니다.
   *
   * @param ctx - Shared CBS runtime helpers and host callbacks. CBS 실행에 필요한 도우미와 외부 콜백 모음입니다.
   * @returns Registration entry containing name, metadata, and callback. 이름, 메타데이터, 콜백이 담긴 등록 정보입니다.
   */
  abstract toRegisterEntry(ctx: CbsContext): CBSRegisterEntry;
}

/**
 * Base class for CBS functions that actually run when parsed.
 * Subclasses fill in metadata fields and implement `execute`.
 *
 * 파싱할 때 실제로 실행되는 CBS 함수의 기반 클래스입니다.
 * 하위 클래스에서 메타데이터 필드를 채우고 `execute`를 구현합니다.
 */
export abstract class CbsFunction extends CbsEntry {
  /**
   * Runs this CBS function and returns the replacement text (or `null` to leave it unchanged).
   * 이 CBS 함수를 실행해 치환할 문자열을 돌려줍니다(바꾸지 않을 때는 `null`).
   *
   * @param ctx - Shared CBS runtime helpers and host callbacks. CBS 실행에 필요한 도우미와 외부 콜백 모음입니다.
   * @param str - Raw matched CBS text. 매칭된 원본 CBS 문자열입니다.
   * @param matcherArg - Current parser state and chat/character info. 현재 파서 상태와 채팅·캐릭터 정보입니다.
   * @param args - Arguments split after `::`. `::` 뒤에 넘어온 인자 목록입니다.
   * @param vars - Temporary variables for the current parse pass, or `null`. 이번 파싱에서 쓰는 임시 변수 맵이며 없으면 `null`입니다.
   * @returns Replacement string, updated text/vars object, or `null`. 치환할 문자열, 텍스트·변수 결과 객체, 또는 `null`입니다.
   */
  abstract execute(
    ctx: CbsContext,
    str: string,
    matcherArg: matcherArg,
    args: string[],
    vars: { [key: string]: string } | null,
  ): RegisterCallbackResult;

  /**
   * Wraps `execute` with `ctx` and returns the registration entry.
   * `ctx`를 연결한 `execute` 콜백을 담아 등록 정보를 반환합니다.
   *
   * @param ctx - Shared CBS runtime helpers and host callbacks. CBS 실행에 필요한 도우미와 외부 콜백 모음입니다.
   * @returns Registration entry ready for `registerFunction`. `registerFunction`에 바로 넘길 수 있는 등록 정보입니다.
   */
  toRegisterEntry(ctx: CbsContext): CBSRegisterEntry {
    const entry: CBSRegisterEntry = {
      name: this.name,
      alias: [...this.alias],
      description: this.description,
      callback: (str, matcherArg, args, vars) =>
        this.execute(ctx, str, matcherArg, args, vars),
    };
    if (this.deprecated) entry.deprecated = this.deprecated;
    if (this.internalOnly !== undefined) entry.internalOnly = this.internalOnly;
    return entry;
  }
}

/**
 * Base class for doc-only CBS entries that the parser or renderer handles directly.
 * 파서나 화면 렌더러가 직접 처리하고, 문서 목록에만 올리는 CBS 항목의 기반 클래스입니다.
 */
export abstract class CbsDocFunction extends CbsEntry {
  /**
   * Returns a doc-only registration entry (`callback: "doc_only"`).
   * `callback: "doc_only"`가 들어간 문서 전용 등록 정보를 반환합니다.
   *
   * @returns Doc-only registration entry. 문서 전용 등록 정보입니다.
   */
  toRegisterEntry(): CBSRegisterEntry {
    const entry: CBSRegisterEntry = {
      name: this.name,
      alias: [...this.alias],
      description: this.description,
      callback: "doc_only",
    };
    if (this.deprecated) entry.deprecated = this.deprecated;
    if (this.internalOnly !== undefined) entry.internalOnly = this.internalOnly;
    return entry;
  }
}
