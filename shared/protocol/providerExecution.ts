import type { JsonObject } from "./json.ts";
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
("use strict");

type NormalizedNodeProviderRequest =
  | { value: NodeProviderExecutionRequest; error?: never }
  | { value?: never; error: string };

function normalizeNodeProviderExecutionRequest(
  input: unknown,
): NormalizedNodeProviderRequest;
function normalizeNodeProviderExecutionRequest(
  input?: unknown,
): NormalizedNodeProviderRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Request body must be an object" };
  }
  const body = input as JsonObject;

  if (
    !Number.isInteger(body.format) ||
    (body.format as number) < 0 ||
    (body.format as number) > 1000
  ) {
    return { error: "format must be an integer from 0 to 1000" };
  }

  if (
    !body.payload ||
    typeof body.payload !== "object" ||
    Array.isArray(body.payload)
  ) {
    return { error: "payload must be an object" };
  }

  return {
    value: {
      format: body.format as number,
      payload: body.payload as JsonObject,
    },
  };
}

const normalizeNodeProviderTransportRequest:
  typeof normalizeNodeProviderExecutionRequest =
  normalizeNodeProviderExecutionRequest;

export {
  normalizeNodeProviderExecutionRequest,
  normalizeNodeProviderTransportRequest,
};
