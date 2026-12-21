import type {
  PromptItem,
  PromptItemAuthorNote,
  PromptItemChat,
  PromptItemChatML,
  PromptItemPlain,
  PromptItemTyped,
} from "@risuai/protocol/domain/promptTypes.ts";
import { safeStructuredClone } from "src/ts/util/polyfill";
import type { PromptCard, PromptLine } from "./PromptDiffModalTypes";

/**
 * Converts a plain-family prompt item into a card.
 * 일반 계열 프롬프트 항목을 카드로 변환합니다.
 *
 * @param item - Plain prompt item. 일반 프롬프트 항목입니다.
 * @returns Prompt card. 프롬프트 카드입니다.
 */
function cardFromPlain(item: PromptItemPlain): PromptCard {
  return {
    kind: 'plain',
    name: item.name ?? `${item.type.toUpperCase()} Prompt`,
    role: item.role,
    header: `${item.type}; ${item.type2}`,
    body: item.text ? item.text : null,
  };
}

/**
 * Converts a ChatML prompt item into a card.
 * ChatML 프롬프트 항목을 카드로 변환합니다.
 *
 * @param item - ChatML prompt item. ChatML 프롬프트 항목입니다.
 * @returns Prompt card. 프롬프트 카드입니다.
 */
function cardFromChatML(item: PromptItemChatML): PromptCard {
  return {
    kind: 'chatml',
    name: item.name ?? item.type.toUpperCase(),
    header: `${item.type}`,
    body: item.text ? item.text : null,
  };
}

/**
 * Converts a typed prompt item into a card.
 * 타입 지정 프롬프트 항목을 카드로 변환합니다.
 *
 * @param item - Typed prompt item. 타입 지정 프롬프트 항목입니다.
 * @returns Prompt card. 프롬프트 카드입니다.
 */
function cardFromTyped(item: PromptItemTyped): PromptCard {
  return {
    kind: 'typed',
    name: item.name ?? item.type.toUpperCase(),
    header: `${item.type}`,
    body: item.innerFormat ? item.innerFormat : null,
  };
}

/**
 * Converts an author-note prompt item into a card.
 * 작성자 노트 프롬프트 항목을 카드로 변환합니다.
 *
 * @param item - Author-note prompt item. 작성자 노트 프롬프트 항목입니다.
 * @returns Prompt card. 프롬프트 카드입니다.
 */
function cardFromAuthorNote(item: PromptItemAuthorNote): PromptCard {
  return {
    kind: 'authorNote',
    name: item.name ?? item.type.toUpperCase(),
    header: `${item.type}`,
    body: item.innerFormat ? item.innerFormat : null,
  };
}

/**
 * Converts a chat-range prompt item into a card.
 * 채팅 범위 프롬프트 항목을 카드로 변환합니다.
 *
 * @param item - Chat prompt item. 채팅 프롬프트 항목입니다.
 * @returns Prompt card. 프롬프트 카드입니다.
 */
function cardFromChat(item: PromptItemChat): PromptCard {
  return {
    kind: 'chat',
    name: item.name ?? item.type.toUpperCase(),
    header: `${item.type}`,
    body: `${item.rangeStart} - ${item.rangeEnd}`,
  };
}

/**
 * Converts one prompt item into a card when supported.
 * 지원되는 프롬프트 항목 하나를 카드로 변환합니다.
 *
 * @param item - Prompt item to convert. 변환할 프롬프트 항목입니다.
 * @returns Prompt card or null for unsupported items. 지원되지 않는 항목의 경우 null입니다.
 */
function toBasicPromptCard(item: PromptItem): PromptCard | null {
  switch (item.type) {
    case 'plain':
    case 'jailbreak':
    case 'cot':
      return cardFromPlain(item);
    case 'chatML':
      return cardFromChatML(item);
    default:
      return null;
  }
}

/**
 * Converts one structured prompt item into a card when supported.
 * 지원되는 구조화 프롬프트 항목 하나를 카드로 변환합니다.
 *
 * @param item - Prompt item to convert. 변환할 프롬프트 항목입니다.
 * @returns Prompt card or null for unsupported items. 지원되지 않는 항목의 경우 null입니다.
 */
function toStructuredPromptCard(item: PromptItem): PromptCard | null {
  switch (item.type) {
    case 'persona':
    case 'description':
    case 'lorebook':
    case 'postEverything':
    case 'memory':
      return cardFromTyped(item);
    case 'authornote':
      return cardFromAuthorNote(item);
    case 'chat':
      return cardFromChat(item);
    default:
      return null;
  }
}

/**
 * Converts one prompt item into a card when supported.
 * 지원되는 프롬프트 항목 하나를 카드로 변환합니다.
 *
 * @param item - Prompt item to convert. 변환할 프롬프트 항목입니다.
 * @returns Prompt card or null for unsupported items. 지원되지 않는 항목의 경우 null입니다.
 */
function toPromptCard(item: PromptItem): PromptCard | null {
  const basic = toBasicPromptCard(item);
  if (basic) return basic;
  return toStructuredPromptCard(item);
}

/**
 * Converts a prompt template into normalized cards.
 * 프롬프트 템플릿을 정규화된 카드로 변환합니다.
 *
 * @param promptTemplate - Prompt template items. 프롬프트 템플릿 항목입니다.
 * @returns Normalized prompt cards. 정규화된 프롬프트 카드입니다.
 */
export function getPromptCards(promptTemplate: readonly PromptItem[]): PromptCard[] {
  const formated = safeStructuredClone([...promptTemplate]);
  const cards: PromptCard[] = [];
  for (const item of formated) {
    const card = toPromptCard(item);
    if (card) {
      cards.push(card);
    }
  }
  return cards;
}

/**
 * Converts prompt cards into line-by-line entries.
 * 프롬프트 카드를 라인 단위 항목으로 변환합니다.
 *
 * @param cards - Prompt cards to flatten. 평탄화할 프롬프트 카드입니다.
 * @returns Prompt lines. 프롬프트 라인입니다.
 */
export function cardsToLines(cards: PromptCard[]): PromptLine[] {
  const out: PromptLine[] = [];
  for (const [id, c] of cards.entries()) {
    const meta = {
      kind: c.kind,
      header: c.header,
      name: c.name,
      id,
    };
    out.push({ ...meta, lineRole: 'name', text: c.name });
    out.push({ ...meta, lineRole: 'header', text: c.header });
    if (c.body != null) {
      for (const line of c.body.split('\n')) {
        out.push({ ...meta, lineRole: 'body', text: line });
      }
    }
  }
  return out;
}

/**
 * Renders cards into the raw text diff input.
 * 카드를 원시 텍스트 차이 입력으로 렌더링합니다.
 *
 * @param cards - Prompt cards to render. 렌더링할 프롬프트 카드입니다.
 * @returns Raw text representation. 원시 텍스트 표현입니다.
 */
export function renderRaw(cards: PromptCard[]): string {
  const lines: string[] = [];
  for (const card of cards) {
    lines.push(`# ${card.name}`);
    lines.push(`## ${card.header}\n`);
    if (card.body) {
      lines.push(...card.body.split('\n'));
    }
    lines.push('');
  }
  while (lines.length && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.join('\n') + '\n';
}
