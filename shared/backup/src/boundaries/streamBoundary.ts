import type { z } from "zod";
import type {
  Fragment,
  Manifest,
  ParsedBackupRecord,
  ParsedFragment,
  ReadFragmentOptions,
  StreamManifestInput,
} from "../stream/databaseBackup.ts";

/**
 * Envelope shape accepted by {@link parseFragmentValue}.
 * {@link parseFragmentValue}가 수락하는 엔벨로프 형태.
 */
interface FragmentEnvelope {
  index: number;
  records: ParsedBackupRecord[];
}

/**
 * Validates an untrusted fragment payload against the fragment envelope schema.
 * 신뢰할 수 없는 프래그먼트 페이로드를 프래그먼트 엔벨로프 스키마로 검증한다.
 *
 * @param schema - Concrete Zod schema for fragment envelopes. 프래그먼트 엔벨로프용 구체 Zod 스키마.
 * @param value - Untrusted decoded fragment value. 신뢰할 수 없는 디코딩된 프래그먼트 값.
 * @param options - Optional expected fragment index check. 선택적 기대 프래그먼트 인덱스 검사.
 * @returns Validated parsed fragment, or `null` on mismatch. 검증된 파싱 프래그먼트 또는 불일치 시 `null`.
 */
export function parseFragmentValue(
  schema: z.ZodType<FragmentEnvelope>,
  value: unknown,
  options: ReadFragmentOptions = {},
): ParsedFragment | null {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return null;
  if (
    options.expectedIndex !== undefined &&
    parsed.data.index !== options.expectedIndex
  ) {
    return null;
  }
  return {
    format: "haejeok-stream-fragment",
    index: parsed.data.index,
    records: parsed.data.records,
  };
}

/**
 * Builds a boundary fragment reader bound to a concrete fragment envelope schema.
 * 구체 프래그먼트 엔벨로프 스키마에 바인딩된 경계 프래그먼트 리더를 생성한다.
 *
 * @param schema - Concrete Zod schema for fragment envelopes. 프래그먼트 엔벨로프용 구체 Zod 스키마.
 * @returns Boundary reader function accepting an untrusted value. 신뢰할 수 없는 값을 받는 경계 리더 함수.
 */
export function createFragmentReader(
  schema: z.ZodType<FragmentEnvelope>,
): (value: unknown, options?: ReadFragmentOptions) => Fragment | null {
  return (value, options) => parseFragmentValue(schema, value, options);
}

/**
 * Builds a boundary parsed-fragment reader bound to a concrete fragment envelope schema.
 * 구체 프래그먼트 엔벨로프 스키마에 바인딩된 경계 파싱 프래그먼트 리더를 생성한다.
 *
 * @param schema - Concrete Zod schema for fragment envelopes. 프래그먼트 엔벨로프용 구체 Zod 스키마.
 * @returns Boundary reader function returning a {@link ParsedFragment} or `null`. {@link ParsedFragment} 또는 `null`을 반환하는 경계 리더 함수.
 */
export function createParsedFragmentReader(
  schema: z.ZodType<FragmentEnvelope>,
): (value: unknown, options?: ReadFragmentOptions) => ParsedFragment | null {
  return (value, options) => parseFragmentValue(schema, value, options);
}

/**
 * Builds a boundary manifest reader bound to a concrete manifest schema and mapper.
 * 구체 매니페스트 스키마와 매퍼에 바인딩된 경계 매니페스트 리더를 생성한다.
 *
 * @param schema - Concrete Zod schema for stream manifests. 스트림 매니페스트용 구체 Zod 스키마.
 * @param mapManifest - Converts validated manifest input to a {@link Manifest}. 검증된 입력을 {@link Manifest}로 변환.
 * @returns Boundary reader function accepting an untrusted value. 신뢰할 수 없는 값을 받는 경계 리더 함수.
 */
export function createManifestReader(
  schema: z.ZodType<StreamManifestInput>,
  mapManifest: (parsed: StreamManifestInput) => Manifest,
): (value: unknown) => Manifest | null {
  return (value) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) return null;
    return mapManifest(parsed.data);
  };
}

/**
 * Routes an untrusted decoded streaming entry to either manifest or fragment handlers.
 * 신뢰할 수 없는 디코딩된 스트림 엔트리를 매니페스트 또는 프래그먼트 처리기로 라우팅한다.
 *
 * @param value - Untrusted decoded entry payload. 신뢰할 수 없는 디코딩된 엔트리 페이로드.
 * @param handler - Callback receiving the boundary value. 경계 값을 전달받는 콜백.
 * @returns Result produced by `handler`. `handler`의 반환 결과.
 */
export async function routeStreamEntryValue<TResult>(
  value: unknown,
  handler: (payload: unknown) => Promise<TResult>,
): Promise<TResult> {
  return await handler(value);
}
