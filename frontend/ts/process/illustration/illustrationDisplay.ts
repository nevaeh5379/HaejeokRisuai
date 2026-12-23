import {
  findIllustrationMarkers,
  type Illustration,
} from "@risuai/protocol/src/illustration.ts";

type IllustrationSlot = { position: number; length: number; id?: string };

/**
 * Collects sorted marker and illustration token positions within narrative text.
 * 본문 텍스트 내에서 마커와 삽화 토큰의 정렬된 위치를 수집함.
 *
 * @param text - Narrative message text. 본문 메시지 텍스트.
 * @param illustrations - Attached illustration metadata. 첨부된 삽화 메타데이터.
 * @returns Sorted slot descriptors. 정렬된 슬롯 설명자 목록.
 */
function collectIllustrationSlots(
  text: string,
  illustrations: Illustration[],
): IllustrationSlot[] {
  const slots: IllustrationSlot[] = (
    text.includes("<Illustration>") ? findIllustrationMarkers(text) : []
  ).map((position) => ({ position, length: "<Illustration>".length }));
  for (const item of illustrations) {
    if (!/^[\w-]+$/.test(item.id) || !item.token) continue;
    const position = text.indexOf(item.token);
    if (position >= 0) {
      slots.push({ position, length: item.token.length, id: item.id });
    }
  }
  slots.sort((a, b) => a.position - b.position);
  return slots;
}

/** Keeps each narrative position stable from an unprepared marker through every generated image. */
export function illustrationDisplayLayout(
  text = "",
  illustrations: Illustration[] = [],
) {
  if (illustrations.length === 0 && !text.includes("<Illustration>")) {
    return { display: text, bindings: "[]" };
  }
  const slots = collectIllustrationSlots(text, illustrations);
  let display = text;
  for (let index = slots.length - 1; index >= 0; index--) {
    const slot = slots[index];
    display =
      display.slice(0, slot.position) +
      `<span data-risu-illustration="${index}"></span>` +
      display.slice(slot.position + slot.length);
  }
  return {
    display,
    bindings: JSON.stringify(
      slots.flatMap((slot, index) => (slot.id ? [{ id: slot.id, index }] : [])),
    ),
  };
}
