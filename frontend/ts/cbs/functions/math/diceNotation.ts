/**
 * Parses RPG dice notation such as `2d6` or `20` into dice count and sides.
 * `2d6` 또는 `20` 같은 RPG 주사위 표기를 주사위 개수와 면 수로 해석합니다.
 *
 * @param text - Dice notation string. 주사위 표기 문자열입니다.
 * @returns Parsed dice count and side count. 해석된 주사위 개수와 면 수입니다.
 */
export function parseDiceNotation(text: string): {
  num: number;
  sides: number;
} {
  const notation = text.split("d");
  let num = 1;
  let sides = 6;
  if (notation.length === 2) {
    num = Number(notation[0] || 1);
    sides = Number(notation[1] || 6);
  } else if (notation.length === 1) {
    sides = Number(notation[0]);
  }
  return { num, sides };
}
