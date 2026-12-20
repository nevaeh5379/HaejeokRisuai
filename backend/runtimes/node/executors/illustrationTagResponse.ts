/**
 * Assertion-free decoding of submodel tag responses.
 * 단언 없는 보조 모델 태그 응답 디코딩 모듈입니다.
 */
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

/** One step of an untrusted candidate path: an object key or an array index. 신뢰할 수 없는 후보 경로의 한 단계: 객체 키 또는 배열 인덱스. */
export type CandidateSegment = string | number;

/**
 * Walks an untrusted value along a path of keys and indices, assertion-free.
 * 단언 없이 키·인덱스 경로로 신뢰할 수 없는 값을 따라가는 함수.
 *
 * @param value - Untrusted starting value. 신뢰할 수 없는 시작 값.
 * @param path - Key and index segments. 키·인덱스 세그먼트 경로.
 * @returns The reached value, or undefined when the path breaks. 도달한 값 또는 경로가 끊긴 경우 undefined.
 */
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

/**
 * Checks whether a response block is visible text rather than reasoning.
 * 응답 블록이 추론이 아닌 표시 텍스트인지 확인하는 함수.
 *
 * @param block - Untrusted response block. 신뢰할 수 없는 응답 블록.
 * @returns True when the block should contribute text. 블록이 텍스트에 기여하면 true.
 */
function isVisibleBlock(block: unknown): boolean {
  return (
    readCandidate(block, ["type"]) !== "thinking" &&
    !readCandidate(block, ["thought"])
  );
}

/**
 * Extracts the visible text of one response block.
 * 응답 블록 하나의 표시 텍스트를 추출하는 함수.
 *
 * @param block - Untrusted response block. 신뢰할 수 없는 응답 블록.
 * @returns Joined visible text, empty when absent. 이어 붙인 표시 텍스트, 없으면 빈 문자열.
 */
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
 *
 * 한국어: 지원하는 제공자 응답 형식에서 사고 블록을 제외한 태그 텍스트를 추출하는 함수.
 *
 * @param data - Parsed JSON response from the submodel. / 보조 모델의 파싱된 JSON 응답.
 * @returns Joined visible text; the shared runner performs final tag cleanup. / 화면용 텍스트를 합친 결과, 최종 태그 정리는 공통 실행기에서 처리.
 * @throws When no supported text field or block list exists. / 지원하는 텍스트 필드·블록 목록이 없는 경우.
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