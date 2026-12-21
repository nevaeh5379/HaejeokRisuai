import type {
  Illustration,
  IllustrationErrorDetails,
} from "@risuai/protocol/src/illustration.ts";

/** State shape of a single illustration slot used by the test fixture.
 * 테스트 픽스처에서 사용하는 단일 일러스트레이션 슬롯의 상태 형태입니다. */
type IllustrationSlotItemState = {
  id: string;
  status: string;
  error: string;
  tags: string | undefined;
  errorDetails: IllustrationErrorDetails | undefined;
  imageId: string | undefined;
  imageIds: string[] | undefined;
  imageTags: Illustration["imageTags"];
  batch: Illustration["batch"];
};

export const item: IllustrationSlotItemState = $state({
  id: "slot",
  status: "failed",
  error: "fallback",
  tags: undefined,
  errorDetails: undefined,
  imageId: undefined,
  imageIds: undefined,
  imageTags: undefined,
  batch: undefined,
});

export const characterStore = $state({
  characters: [
    {
      chaId: "character",
      chats: [
        { id: "chat", message: [{ chatId: "message", illustrations: [item] }] },
      ],
    },
  ],
});
