import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import { replaceThoughtBlocks } from "@risuai/chat-core/thoughts.ts";
import { risuChatParser } from "./parser.svelte";

const STARTER = "<|im_start|>";
const SEPARATOR = "<|im_sep|>";
const ENDER = "<|im_end|>";

type ChatMLRole = "system" | "user" | "assistant";

type RoleToken = {
  prefix: string;
  role: ChatMLRole;
  skip: number;
};

const ROLE_TOKENS: readonly RoleToken[] = [
  { prefix: `user${SEPARATOR}`, role: "user", skip: 4 + SEPARATOR.length },
  {
    prefix: `system${SEPARATOR}`,
    role: "system",
    skip: 6 + SEPARATOR.length,
  },
  {
    prefix: `assistant${SEPARATOR}`,
    role: "assistant",
    skip: 9 + SEPARATOR.length,
  },
  { prefix: "user ", role: "user", skip: 5 },
  { prefix: "user\n", role: "user", skip: 5 },
  { prefix: "system ", role: "system", skip: 7 },
  { prefix: "system\n", role: "system", skip: 7 },
  { prefix: "assistant ", role: "assistant", skip: 10 },
  { prefix: "assistant\n", role: "assistant", skip: 10 },
];

/**
 * Splits a ChatML message body into its declared role and remaining content.
 * Defaults to the `user` role when no known role prefix is present.
 * ChatML 메시지 본체를 선언된 역할과 나머지 내용으로 나눔.
 * 알려진 역할 접두사가 없으면 기본값 `user` 역할을 사용함.
 *
 * @param message - Raw message body after the starter marker. 스타터 마커 이후의 원본 메시지 본체.
 * @returns Parsed role and content. 파싱된 역할과 내용.
 */
function splitRole(message: string): { role: ChatMLRole; content: string } {
  for (const token of ROLE_TOKENS) {
    if (message.startsWith(token.prefix)) {
      return { role: token.role, content: message.substring(token.skip) };
    }
  }
  return { role: "user", content: message };
}

/**
 * Extracts `<Thoughts>...</Thoughts>` blocks out of the message body.
 * 메시지 본체에서 `<Thoughts>...</Thoughts>` 블록을 추출함.
 *
 * @param content - Message body to clean. 정리할 메시지 본체.
 * @returns Body without thought blocks and the extracted thoughts. 사고 블록이 제거된 본체와 추출된 사고 목록.
 */
function extractThoughts(content: string): {
  content: string;
  thoughts: string[];
} {
  const thoughts: string[] = [];
  const cleaned = replaceThoughtBlocks(content, (thought) => {
    if (thought.length > 0) thoughts.push(thought);
    return "";
  });
  return { content: cleaned, thoughts };
}

/**
 * Parses ChatML-formatted data into OpenAI chat messages.
 * ChatML 형식의 데이터를 OpenAI 채팅 메시지로 파싱함.
 *
 * @param data - Raw ChatML text. 원본 ChatML 텍스트.
 * @returns Parsed messages, or `null` when the data does not start with the starter marker. 파싱된 메시지 목록, 스타터 마커로 시작하지 않으면 `null`.
 */
export function parseChatML(data: string): OpenAIChat[] | null {
  const trimmedData = data.trim();
  if (!trimmedData.startsWith(STARTER)) return null;

  return trimmedData
    .split(STARTER)
    .filter((f) => f !== "")
    .map((message) => {
      const split = splitRole(message);
      let content = split.content.trim();

      if (content.endsWith(ENDER)) {
        content = content.substring(0, content.length - ENDER.length);
      }

      const extracted = extractThoughts(content);

      return {
        role: split.role,
        content: risuChatParser(extracted.content),
        thoughts: extracted.thoughts,
      };
    });
}