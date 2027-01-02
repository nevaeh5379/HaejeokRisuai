import type { GlobalFetchArgs, globalFetch } from "../../core/globalApi.svelte";
import {
  fetchComfyWorkflowJsonBoundary,
  fetchComfyWorkflowObjectInfo,
  parseComfyWorkflowList,
} from "../boundaries/comfyWorkflow";

export const COMFY_WORKFLOW_REQUEST_TIMEOUT_MS = 30_000;

export const COMFY_WORKFLOW_LIST_PATH =
  "/userdata?dir=workflows&recurse=true&split=false&full_info=true";

export { fetchComfyWorkflowObjectInfo, parseComfyWorkflowList };

/** Bound the complete operation, even when a native transport ignores abort. */
export async function withComfyWorkflowTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMessage: string,
  timeoutMs = COMFY_WORKFLOW_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** Use the finite JSON transport, not the native SSE/event stream transport. */
export function fetchComfyWorkflowJson(
  url: string,
  fetchJson: (
    url: string,
    options: GlobalFetchArgs,
  ) => ReturnType<typeof globalFetch>,
  timeoutMessage: string,
) {
  return fetchComfyWorkflowJsonBoundary(url, fetchJson, {
    timeoutMessage,
    timeoutMs: COMFY_WORKFLOW_REQUEST_TIMEOUT_MS,
    withTimeout: (operation, message) =>
      withComfyWorkflowTimeout(
        operation,
        message,
        COMFY_WORKFLOW_REQUEST_TIMEOUT_MS,
      ),
  });
}
