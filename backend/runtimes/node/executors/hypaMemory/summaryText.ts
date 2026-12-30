/** Regex matching inlay image markers. 인레이 이미지 마처를 매칭하는 정규식. */
const INLAY_RE = /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g;

/** One parsed ChatML message. 파싱된 ChatML 메시지 하나. */
export interface ChatMLMessage {
  role: "user" | "system" | "assistant";
  content: string;
  thoughts: string[];
}

/** Parsed ChatML payload with its parse flag. 파싱 플래그를 포함한 파싱된 ChatML 페이로드. */
export interface ChatMLParseResult {
  messages: ChatMLMessage[];
  parseContents: boolean;
}

/** Replaces inlay image markers with a placeholder. 인레이 이미지 마처를 자리표시자로 대체하는 함수. */
export function sanitizeSummaryText(text: unknown): string {
  return String(text).replace(INLAY_RE, "[Image]");
}

/** Removes `<Thoughts>` blocks, collecting their contents. `<Thoughts>` 블록을 제거하고 그 내용을 수집하는 함수. */
function stripThoughts(value: string): {
  content: string;
  thoughts: string[];
} {
  const ender = "<|im_end|>";
  const trimmed = value.trim();
  const withoutEnder = trimmed.endsWith(ender)
    ? trimmed.substring(0, trimmed.length - ender.length)
    : trimmed;
  const thoughts: string[] = [];
  const content = withoutEnder.replace(
    /<Thoughts>(.+)<\/Thoughts>/gms,
    (_match: string, thought: string) => {
      thoughts.push(thought);
      return "";
    },
  );
  return { content, thoughts };
}

/** Extracts the role and trims separators from one raw ChatML record. 원시 ChatML 레코드에서 역할을 추출하고 구분자를 제거하는 함수. */
function parseChatMLRecord(raw: string): ChatMLMessage {
  const separator = "<|im_sep|>";
  let value = raw;
  let role: ChatMLMessage["role"] = "user";
  const candidates: readonly ChatMLMessage["role"][] = [
    "user",
    "system",
    "assistant",
  ];
  for (const candidate of candidates) {
    if (value.startsWith(candidate + separator)) {
      role = candidate;
      value = value.substring(candidate.length + separator.length);
      break;
    }
    if (
      value.startsWith(candidate + " ") ||
      value.startsWith(candidate + "\n")
    ) {
      role = candidate;
      value = value.substring(candidate.length + 1);
      break;
    }
  }
  const stripped = stripThoughts(value);
  return { role, content: stripped.content, thoughts: stripped.thoughts };
}

/** Parses a raw ChatML prompt, returning `null` when it is not ChatML. ChatML이 아닌 경우 `null`을 반환하는 원시 ChatML 파서. */
export function parseChatMLRaw(data: unknown): ChatMLParseResult | null {
  const starter = "<|im_start|>";
  const trimmed = String(data).trim();
  if (!trimmed.startsWith(starter)) return null;
  const messages = trimmed
    .split(starter)
    .filter(Boolean)
    .map((raw) => parseChatMLRecord(String(raw)));
  return { messages, parseContents: true };
}

/** Builds summary messages from a prompt, preferring ChatML parsing. ChatML 파싱을 우선하는 프롬프트 기반 요약 메시지 생성. */
export function buildSummaryMessages(
  prompt: string,
  text: string,
): ChatMLParseResult {
  const parsed = parseChatMLRaw(prompt.replaceAll("{{slot}}", text));
  if (parsed) return parsed;
  return {
    messages: [
      { role: "user", content: text, thoughts: [] },
      { role: "system", content: prompt, thoughts: [] },
    ],
    parseContents: false,
  };
}
