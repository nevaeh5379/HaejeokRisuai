/**
 * Removes reasoning blocks such as `<Thoughts>`, `<think>`, or `<thinking>`,
 * whether closed or unclosed.
 * 닫혀 있거나 닫히지 않은 `<Thoughts>`, `<think>`, `<thinking>` 등의 추론 블록을 제거함.
 *
 * @param text - Raw message or model output text. 원본 메시지 또는 모델 출력 텍스트.
 * @returns Text with reasoning blocks stripped and outer whitespace trimmed. 추론 블록을 제거하고 양끝 공백을 정리한 텍스트.
 */
export function stripThoughts(text: string): string {
  return text
    .replace(/<(Thoughts|think|thinking)>[\s\S]*?(<\/\1>|$)/gi, "")
    .trim();
}
