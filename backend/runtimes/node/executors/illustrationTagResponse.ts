/**
 * Decoding of submodel tag responses.
 * 보조 모델 태그 응답 디코딩 모듈.
 */
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

/** One step of a candidate path: an object key or an array index. 후보 경로의 한 단계 (객체 키 또는 배열 인덱스). */
export type CandidateSegment = string | number;

/** Walks a value along a path of object keys and array indices. 객체 키와 배열 인덱스 경로로 값을 탐색한다. */
export function readCandidate(
  value: unknown,
  path: CandidateSegment[],
): unknown {
  let current: unknown = value;
  for (const segment of path) {
    if (current === null || current === undefined) return undefined;
    if (typeof segment === "number") {
      if (!Array.isArray(current)) return undefined;
      const item: unknown = current[segment];
      current = item;
      continue;
    }
    if (typeof current !== "object") return undefined;
    current = objectProperty(current, segment);
  }
  return current;
}

/** Checks whether a response block is visible text rather than reasoning. 응답 블록이 추론 블록이 아닌 표시 텍스트인지 확인한다. */
function isVisibleBlock(block: unknown): boolean {
  return (
    readCandidate(block, ["type"]) !== "thinking" &&
    !readCandidate(block, ["thought"])
  );
}

/** Extracts the visible text of a response block. 응답 블록의 표시 텍스트를 추출한다. */
function blockText(block: unknown): string {
  const direct = readCandidate(block, ["text"]);
  if (direct !== undefined && direct !== null) return String(direct);
  const parts = readCandidate(block, ["content"]);
  if (!Array.isArray(parts)) return "";
  const texts: string[] = [];
  for (const part of parts) {
    if (readCandidate(part, ["type"]) !== "output_text") continue;
    const text = readCandidate(part, ["text"]);
    texts.push(text === undefined || text === null ? "" : String(text));
  }
  return texts.join("\n");
}

/**
 * Extracts tag text from supported provider response shapes, excluding thinking blocks.
 * 지원하는 제공자 응답 형식에서 사고 블록을 제외한 태그 텍스트를 추출한다.
 *
 * @param data - Parsed JSON response from the submodel. 보조 모델의 파싱된 JSON 응답.
 * @returns Joined visible text; final tag cleanup runs in the shared runner. 합쳐진 표시 텍스트 (최종 태그 정리는 공통 실행기에서 처리).
 * @throws When no supported text field or block list exists. 지원하는 텍스트 필드나 블록 목록이 없을 때 예외를 던진다.
 */
export function decodeIllustrationTagResponse(data: unknown): string {
  const result = [
    readCandidate(data, ["choices", 0, "message", "content"]),
    readCandidate(data, ["choices", 0, "text"]),
    readCandidate(data, ["message", "content"]),
    readCandidate(data, ["output_text"]),
    readCandidate(data, ["text"]),
    readCandidate(data, ["output"]),
    readCandidate(data, ["results", 0, "text"]),
    readCandidate(data, ["generations", 0, "text"]),
    readCandidate(data, ["data", 0]),
  ].find((item) => item !== undefined && item !== null);
  if (typeof result === "string") return result;
  const blocks = Array.isArray(result)
    ? result
    : (readCandidate(data, ["content"]) ??
      readCandidate(data, ["candidates", 0, "content", "parts"]));
  if (!Array.isArray(blocks)) {
    throw new Error("The submodel returned no image tags");
  }
  return blocks
    .filter((block) => isVisibleBlock(block))
    .map((block) => blockText(block))
    .join("\n");
}