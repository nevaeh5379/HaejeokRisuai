import type { z } from "zod";
import type {
  RealtimeEventFrame,
  RealtimeEventMap,
  RealtimeEventName,
} from "../src/realtimeEvents.ts";

/**
 * Per-event Zod schema registry used by the realtime boundary parser.
 * 실시간 경계 파서가 사용하는 이벤트별 Zod 스키마 레지스트리.
 */
export type RealtimeEventSchemaMap = {
  [K in RealtimeEventName]: z.ZodType<RealtimeEventMap[K]>;
};

function parseSingleFrame<K extends RealtimeEventName>(
  event: K,
  schema: z.ZodType<RealtimeEventMap[K]>,
  data: unknown,
): { event: K; data: RealtimeEventMap[K] } | null {
  const parsed = schema.safeParse(data);
  if (!parsed.success) return null;
  return { event, data: parsed.data };
}

/**
 * Creates boundary parsers for untrusted realtime WebSocket event frames.
 * 신뢰할 수 없는 실시간 WebSocket 이벤트 프레임용 경계 파서를 생성한다.
 *
 * @param eventNameSchema - Zod enum schema for valid event names. 유효한 이벤트 이름 Zod enum 스키마.
 * @param envelopeSchema - Discriminated union schema for `{ event, data }`. `{ event, data }` 판별 유니온 스키마.
 * @param schemas - Per-event Zod schemas. 이벤트별 Zod 스키마 맵.
 * @returns Envelope and named-event boundary parsers. 엔벨로프 및 이름 기반 이벤트 경계 파서.
 */
export function createRealtimeEventParsers(
  eventNameSchema: z.ZodType<RealtimeEventName>,
  envelopeSchema: z.ZodType<RealtimeEventFrame>,
  schemas: RealtimeEventSchemaMap,
): {
  parseRealtimeEventEnvelope: (rawEnvelope: unknown) => RealtimeEventFrame | null;
  parseRealtimeEvent: (
    eventName: string,
    data: unknown,
  ) => RealtimeEventFrame | null;
} {
  return {
    parseRealtimeEventEnvelope: (rawEnvelope: unknown) => {
      const parsed = envelopeSchema.safeParse(rawEnvelope);
      return parsed.success ? parsed.data : null;
    },
    parseRealtimeEvent: (eventName: string, data: unknown) => {
      const parsedName = eventNameSchema.safeParse(eventName);
      if (!parsedName.success) return null;
      switch (parsedName.data) {
        case "illustration-progress":
          return parseSingleFrame(
            "illustration-progress",
            schemas["illustration-progress"],
            data,
          );
        case "database-change":
          return parseSingleFrame(
            "database-change",
            schemas["database-change"],
            data,
          );
        case "model-job":
          return parseSingleFrame("model-job", schemas["model-job"], data);
        case "generation-state":
          return parseSingleFrame(
            "generation-state",
            schemas["generation-state"],
            data,
          );
        case "local-backup-import-progress":
          return parseSingleFrame(
            "local-backup-import-progress",
            schemas["local-backup-import-progress"],
            data,
          );
        case "ready":
          return parseSingleFrame("ready", schemas.ready, data);
        case "resync-required":
          return parseSingleFrame(
            "resync-required",
            schemas["resync-required"],
            data,
          );
      }
    },
  };
}
