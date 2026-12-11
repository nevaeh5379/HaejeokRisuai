import type { StreamResponseChunk } from "../../../request/requestContracts";

/**
 * Parses a JSON options string passed from a Lua/Python script.
 * Returns an empty object when the string is missing, invalid JSON, or not an object.
 *
 * Lua/Python 스크립트에서 전달된 JSON 옵션 문자열을 해석합니다.
 * 문자열이 없거나 잘못된 JSON이거나 객체가 아닌 경우 빈 객체를 반환합니다.
 */
export const parseLuaOptions = (optionsStr?: string) => {
  if (!optionsStr) return {};

  try {
    const parsed = JSON.parse(optionsStr);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

/**
 * Reads a chat response stream chunk by chunk and collects the streamed text.
 * The most recent string chunk wins, and the reader lock is always released.
 *
 * 채팅 응답 스트림을 청크 단위로 읽으며 스트리밍된 텍스트를 수집합니다.
 * 가장 마지막에 받은 문자열 청크가 우선되며, 리더 락은 항상 해제됩니다.
 */
export const collectLuaStreamText = async (
  stream: ReadableStream<StreamResponseChunk>,
) => {
  const reader = stream.getReader();
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      if (value && typeof value["0"] === "string") text = value["0"];
    }
  } finally {
    reader.releaseLock();
  }

  return text;
};