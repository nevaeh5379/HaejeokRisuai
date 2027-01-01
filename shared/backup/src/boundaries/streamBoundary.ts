import type { z } from "zod";
import type {
  Manifest,
  ParsedBackupRecord,
  ParsedFragment,
  ReadFragmentOptions,
  StreamManifestInput,
} from "../stream/databaseBackup.ts";

/**
 * Envelope shape accepted by {@link createParsedFragmentReader}.
 * {@link createParsedFragmentReader}가 수락하는 엔벨로프 형태.
 */
interface FragmentEnvelope {
  index: number;
  records: ParsedBackupRecord[];
}

/**
 * Builds a boundary fragment reader bound to a concrete fragment envelope schema.
 * 구체 프래그먼트 엔벨로프 스키마에 바인딩된 경계 프래그먼트 리더를 생성한다.
 *
 * @param schema - Concrete Zod schema for fragment envelopes. 프래그먼트 엔벨로프용 구체 Zod 스키마.
 * @returns Boundary reader returning a validated {@link ParsedFragment} or `null`. 검증된 {@link ParsedFragment} 또는 `null`을 반환하는 경계 리더 함수.
 */
export function createParsedFragmentReader(
  schema: z.ZodType<FragmentEnvelope>,
): (value: unknown, options?: ReadFragmentOptions) => ParsedFragment | null {
  return (value, options = {}) => {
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
  };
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
