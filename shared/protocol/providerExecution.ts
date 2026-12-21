import { z } from "zod";
import type { JsonObject } from "./json.ts";
import { parseJsonObject } from "./jsonValue.ts";
import type {
  ChatFailureResponse,
  ChatSuccessResponse,
} from "../chat/types.ts";

import type { ProviderRoute } from "../chat/providerRouting.ts";

export interface NodeProviderExecutionRequest {
  format: number;
  /** Provider-specific request document, forwarded as opaque JSON. */
  payload: JsonObject;
}

export type NodeProviderSerializableResponse =
  ChatSuccessResponse | ChatFailureResponse;

export type NodeProviderExecutionResult =
  | { handled: false }
  | { handled: true; response: NodeProviderSerializableResponse };

export interface NodeProviderCapabilities {
  formats: number[];
  routes: ProviderRoute[];
  transportFormats?: number[];
}

export interface NodeProviderTransportRequest {
  format: number;
  /** Provider-specific request document, forwarded as opaque JSON. */
  payload: JsonObject;
}

export type NodeProviderTransportResult =
  | { handled: false }
  | {
      handled: true;
      response: {
        ok: boolean;
        status: number;
        data: unknown;
      };
    };

type NormalizedNodeProviderRequest =
  | { value: NodeProviderExecutionRequest; error?: never }
  | { value?: never; error: string };

const rawProviderExecutionRequestSchema = z.object({
  format: z.unknown().optional(),
  payload: z.unknown().optional(),
});

function parseFormat(value: unknown): number | null {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 1000
  ) {
    return null;
  }
  return value;
}

function normalizeNodeProviderExecutionRequest(
  input: unknown,
): NormalizedNodeProviderRequest;
function normalizeNodeProviderExecutionRequest(
  input?: unknown,
): NormalizedNodeProviderRequest {
  if (Array.isArray(input)) {
    return { error: "Request body must be an object" };
  }
  const parsed = rawProviderExecutionRequestSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Request body must be an object" };
  }

  const format = parseFormat(parsed.data.format);
  if (format === null) {
    return { error: "format must be an integer from 0 to 1000" };
  }
  const payload = parseJsonObject(parsed.data.payload);
  if (!payload) return { error: "payload must be an object" };

  return { value: { format, payload } };
}

const normalizeNodeProviderTransportRequest:
  typeof normalizeNodeProviderExecutionRequest =
  normalizeNodeProviderExecutionRequest;

export {
  normalizeNodeProviderExecutionRequest,
  normalizeNodeProviderTransportRequest,
};