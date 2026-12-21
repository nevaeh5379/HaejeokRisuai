import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";

/**
 * Builds the non-empty tuple shape required by rest parameters typed
 * `[K, ...K[]]`, which plain arrays cannot satisfy.
 *
 * 일반 배열로는 만족할 수 없는 `[K, ...K[]]` 타입의 rest parameter가
 * 요구하는 비어 있지 않은 튜플 형태를 만듭니다.
 *
 * @param first - First key, guaranteed present by the caller. 호출 측에서 존재가 보장되는 첫 번째 키입니다.
 * @param rest - Remaining keys, may be empty. 나머지 키이며 비어 있을 수 있습니다.
 * @returns A tuple usable for spread reads. 스프레드 읽기에 사용할 수 있는 튜플입니다.
 */
function makeReadKeys<K extends string>(
  first: K,
  rest: readonly K[],
): [K, ...K[]] {
  return [first, ...rest];
}

/**
 * Tuple form of every character field key, so a single `character.read` call
 * can fetch all fields in one statement without type assertions.
 *
 * 형 변환 없이 단일 `character.read` 호출로 모든 필드를 한 번에 조회할 수
 * 있도록 모든 캐릭터 필드 키의 튜플 형태입니다.
 */
export const CHARACTER_READ_KEYS = makeReadKeys<keyof CharacterFields>(
  CHARACTER_KEYS[0],
  CHARACTER_KEYS,
);