import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";

/**
 * Builds the non-empty tuple shape required by rest parameters typed
 * `[K, ...K[]]`, which plain arrays cannot satisfy.
 *
 * 일반 배열로는 만족할 수 없는 `[K, ...K[]]` 타입의 rest parameter가
 * 요구하는 비어 있지 않은 튜플 형태를 만듦.
 *
 * @param first - First key, guaranteed present by the caller. 호출 측에서 존재가 보장되는 첫 번째 키.
 * @param rest - Remaining keys, may be empty. 나머지 키. 비어 있을 수 있음.
 * @returns A tuple usable for spread reads. 스프레드 읽기에 사용할 수 있는 튜플.
 */
function makeReadKeys<K extends string>(
  first: K,
  rest: readonly K[],
): [K, ...K[]] {
  return [first, ...rest];
}

/**
 * Tuple form of every character field key for fetching all fields in a single
 * `character.read` call.
 *
 * 단일 `character.read` 호출로 모든 필드를 조회하기 위한 전체 캐릭터 필드 키 튜플.
 */
export const CHARACTER_READ_KEYS = makeReadKeys<keyof CharacterFields>(
  CHARACTER_KEYS[0],
  CHARACTER_KEYS,
);