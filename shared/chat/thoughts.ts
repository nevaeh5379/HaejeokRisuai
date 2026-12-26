const OPEN_TAG = "<Thoughts>";
const CLOSE_TAG = "</Thoughts>";

export interface ReplaceThoughtBlocksOptions {
  /** Whether to strip trailing newlines immediately following `</Thoughts>`. `</Thoughts>` 직후의 줄바꿈 제거 여부. */
  stripTrailingNewlines?: boolean;
}

/**
 * Replaces balanced `<Thoughts>...</Thoughts>` blocks using depth tracking,
 * handling nested blocks cleanly and leaving unclosed blocks untouched.
 * 깊이 추적을 사용해 균형 잡힌 `<Thoughts>...</Thoughts>` 블록을 치환하며,
 * 중첩 블록을 안전하게 처리하고 닫히지 않은 블록은 그대로 유지합니다.
 *
 * @param data - Input text containing optional `<Thoughts>` blocks. `<Thoughts>` 블록이 포함될 수 있는 입력 텍스트.
 * @param replacer - Callback invoked with the inner content and full matched block. 내부 텍스트와 전체 블록을 받는 콜백.
 * @param options - Optional trailing newline handling. 후행 줄바꿈 처리 옵션.
 * @returns Text with all complete `<Thoughts>` blocks replaced. 완성된 `<Thoughts>` 블록이 치환된 텍스트.
 */
export function replaceThoughtBlocks(
  data: string,
  replacer: (inner: string, fullMatch: string) => string,
  options?: ReplaceThoughtBlocksOptions,
): string {
  if (!data.includes(OPEN_TAG)) return data;

  const stripTrailingNewlines = options?.stripTrailingNewlines ?? false;
  let result = "";
  let cursor = 0;

  while (cursor < data.length) {
    const start = data.indexOf(OPEN_TAG, cursor);
    if (start === -1) {
      result += data.slice(cursor);
      break;
    }

    result += data.slice(cursor, start);

    const contentStart = start + OPEN_TAG.length;
    let searchPos = contentStart;
    let depth = 1;
    let firstClose = -1;
    let matchedClose = -1;

    while (depth > 0) {
      const nextOpen = data.indexOf(OPEN_TAG, searchPos);
      const nextClose = data.indexOf(CLOSE_TAG, searchPos);
      if (nextClose === -1) break;
      if (firstClose === -1) firstClose = nextClose;

      if (nextOpen !== -1 && nextOpen < nextClose) {
        depth += 1;
        searchPos = nextOpen + OPEN_TAG.length;
      } else {
        depth -= 1;
        searchPos = nextClose + CLOSE_TAG.length;
        if (depth === 0) {
          matchedClose = nextClose;
        }
      }
    }

    const closeIdx = matchedClose !== -1 ? matchedClose : firstClose;
    if (closeIdx === -1) {
      // Unclosed block: leave remaining text untouched.
      result += data.slice(start);
      break;
    }

    let end = closeIdx + CLOSE_TAG.length;
    if (stripTrailingNewlines) {
      while (end < data.length && (data[end] === "\n" || data[end] === "\r")) {
        end += 1;
      }
    }

    const inner = data.slice(contentStart, closeIdx);
    const fullMatch = data.slice(start, end);
    result += replacer(inner, fullMatch);
    cursor = end;
  }

  return result;
}
