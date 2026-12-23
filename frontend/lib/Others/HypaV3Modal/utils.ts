import { processScriptFull, risuChatParser } from "src/ts/process/scripts/scripts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type { SerializableSummary } from "@risuai/protocol/domain/hypaV3Data.ts";
import { alertConfirm } from "src/ts/gui/alert";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import type { Category } from "./types";

export async function alertConfirmTwice(
  firstMessage: string,
  secondMessage: string,
): Promise<boolean> {
  return (
    (await alertConfirm(firstMessage)) && (await alertConfirm(secondMessage))
  );
}

export type DualActionParams = {
  onMainAction?: () => void;
  onAlternativeAction?: () => void;
};

export function handleDualAction(
  element: HTMLElement,
  params: DualActionParams = {},
) {
  const DOUBLE_TAP_DELAY = 300;
  let activeParams = params;

  const state: { lastTap: number; tapTimeout: number | undefined } = {
    lastTap: 0,
    tapTimeout: undefined,
  };

  const handleTouch = (event: TouchEvent) => {
    const currentTime = new Date().getTime();
    const tapLength = currentTime - state.lastTap;

    if (tapLength < DOUBLE_TAP_DELAY && tapLength > 0) {
      // Double tap detected
      event.preventDefault();
      window.clearTimeout(state.tapTimeout); // Cancel the first tap timeout
      activeParams.onAlternativeAction?.();
      state.lastTap = 0; // Reset state
    } else {
      state.lastTap = currentTime; // First tap
      // Delayed single tap execution
      state.tapTimeout = window.setTimeout(() => {
        if (state.lastTap === currentTime)
        // If no double tap occurred
        {
          activeParams.onMainAction?.();
        }
      }, DOUBLE_TAP_DELAY);
    }
  };

  const handleClick = (event: MouseEvent) => {
    if (event.shiftKey) activeParams.onAlternativeAction?.();
    else activeParams.onMainAction?.();
  };

  if ("ontouchend" in window)
  // Mobile environment
  {
    element.addEventListener("touchend", handleTouch);
  } else
  // Desktop environment
  {
    element.addEventListener("click", handleClick);
  }

  return {
    destroy() {
      if ("ontouchend" in window) {
        element.removeEventListener("touchend", handleTouch);
      } else element.removeEventListener("click", handleClick);

      window.clearTimeout(state.tapTimeout); // Cleanup timeout
    },
    update(newParams: DualActionParams) {
      activeParams = newParams;
    },
  };
}

export async function getFirstMessage(): Promise<string | null> {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return null;

  const sql = await getSqlStorage();
  const [char, chat] = await Promise.all([
    sql.character.read(chaId, "firstMessage", "alternateGreetings"),
    sql.chat.read(chatId, "fmIndex"),
  ]);

  const fmIndex = chat.fmIndex;
  if (fmIndex === -1) return char.firstMessage;
  if (typeof fmIndex !== "number") return null;
  return char.alternateGreetings[fmIndex]
    ? char.alternateGreetings[fmIndex]
    : null;
}

export async function processRegexScript(
  msg: Message,
  msgIndex: number = -1,
): Promise<Message> {
  const chaId = activeSelection.chaId;
  if (!chaId) return msg;

  const sql = await getSqlStorage();
  const [firstKey, ...restKeys] = CHARACTER_KEYS;
  const char = await sql.character.read(chaId, firstKey, ...restKeys);
  const newData: string = (
    await processScriptFull(
      char,
      risuChatParser(msg.data, { chara: char, role: msg.role }),
      "editprocess",
      msgIndex,
      {
        chatRole: msg.role,
      },
    )
  ).data;

  return {
    ...msg,
    data: newData,
  };
}

export function getCategoryName(
  categoryId: string | undefined,
  categories: Category[],
): string {
  const category = categories.find((c) => c.id === (categoryId || ""));
  return category?.name || m.hypaV3Modal_unclassified();
}

export function createCategoryId(): string {
  return `cat_${Date.now()}`;
}

export function shouldShowSummary(
  summary: SerializableSummary,
  index: number,
  showImportantOnly: boolean,
  selectedCategoryFilter: string,
): boolean {
  if (showImportantOnly && !summary.isImportant) return false;

  if (selectedCategoryFilter !== "all") {
    const summaryCategory = summary.categoryId || "";
    if (summaryCategory !== selectedCategoryFilter) return false;
  }

  return true;
}

export function isGuidLike(str: string): boolean {
  const strTrimed = str.trim();
  if (strTrimed.length < 4) return false;
  return /^[0-9a-f]{4,12}(-[0-9a-f]{4,12}){0,4}-?$/i.test(strTrimed);
}

/**
 * Adds every 1-based index covered by a `start-end` range part to the
 * selection when both bounds are valid numbers.
 * 양쪽 경계가 유효한 숫자인 `시작-끝` 범위 파트가 선택에 포함하는
 * 1 기반 모든 인덱스를 추가함.
 *
 * @param part - Range part such as `2-5`. `2-5`와 같은 범위 파트.
 * @param totalCount - Total number of items. 전체 항목 수.
 * @param target - Selection set to add indices to. 인덱스를 추가할 선택 집합.
 */
function addRangePartIndices(
  part: string,
  totalCount: number,
  target: Set<number>,
): void {
  const [startStr, endStr] = part.split("-").map((s) => s.trim());
  const start = Number.parseInt(startStr);
  const end = Number.parseInt(endStr);

  if (Number.isNaN(start) || Number.isNaN(end) || start > end) return;

  for (let i = start; i <= end; i++) {
    const index = i - 1;
    if (index >= 0 && index < totalCount) target.add(index);
  }
}

/**
 * Adds a single 1-based index part to the selection when it is a valid
 * number inside the total count.
 * 단일 파트가 전체 범위 내의 유효한 숫자이면 해당 1 기반 인덱스를
 * 선택에 추가함.
 *
 * @param part - Single index part such as `3`. `3`과 같은 단일 인덱스 파트.
 * @param totalCount - Total number of items. 전체 항목 수.
 * @param target - Selection set to add the index to. 인덱스를 추가할 선택 집합.
 */
function addSinglePartIndex(
  part: string,
  totalCount: number,
  target: Set<number>,
): void {
  const num = Number.parseInt(part);
  if (Number.isNaN(num)) return;
  const index = num - 1;
  if (index >= 0 && index < totalCount) target.add(index);
}

/**
 * Parses a comma-separated selection input of single indices and ranges
 * into a set of 0-based item indices.
 * 쉼표로 구분된 단일 인덱스 및 범위 선택 입력을 0 기반 항목 인덱스
 * 집합으로 파싱함.
 *
 * @param input - Raw comma-separated input. 원본 쉼표 구분 입력.
 * @param totalCount - Total number of items. 전체 항목 수.
 * @returns Set of selected 0-based indices. 선택된 0 기반 인덱스의 집합.
 */
export function parseSelectionInput(
  input: string,
  totalCount: number,
): Set<number> {
  const newSelection = new Set<number>();
  const parts = input
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s);

  for (const part of parts) {
    if (part.includes("-")) addRangePartIndices(part, totalCount, newSelection);
    else addSinglePartIndex(part, totalCount, newSelection);
  }

  return newSelection;
}
