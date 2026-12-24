import {
  formatProviderMessages,
  requiresUserTurnOnContinue,
} from "@risuai/chat-core/providerPrompt.ts";
import { executeBrowserProvider } from "./browserProviderRegistry";
import { prepareBrowserProviderContext } from "./providerContextAdapter";
import { notifyModelRequest, trackModelResponse } from "./modelRequestNotices";
import { getRequestModelLabel } from "../models/modelString";
import { safeStructuredClone } from "../../util/polyfill";
import type { ModelModeExtended } from "./shared";

export type {
  ToolCall,
  requestDataArgument,
  RequestDataArgumentExtended,
  requestDataResponse,
  StreamResponseChunk,
} from "./requestContracts";
import type {
  requestDataArgument,
  RequestDataArgumentExtended,
  requestDataResponse,
} from "./requestContracts";

export async function requestChatDataMain(
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal?: AbortSignal,
): Promise<requestDataResponse> {
  const { prepared, messageFormatting } = await prepareBrowserProviderContext(
    arg,
    model,
  );

  if (prepared.pluginBlocked) {
    return {
      type: "fail",
      result: "Plugin calls are blocked by the caller.",
    };
  }

  const targ: RequestDataArgumentExtended = {
    ...arg,
    ...prepared,
    formated: safeStructuredClone(arg.formated),
    bias: arg.bias,
    currentChar: arg.currentChar,
    abortSignal,
    mode: model,
  };

  const format = targ.modelInfo.format;

  targ.formated = formatProviderMessages(
    targ.formated,
    targ.modelInfo.flags,
    {
      ...messageFormatting,
      ensureUserEndOnContinue:
        Boolean(targ.continue) &&
        requiresUserTurnOnContinue(format, targ.modelInfo.flags),
    },
  );

  if (targ.previewBody) return executeBrowserProvider(format, targ);
  const label =
    targ.aiModel === "reverse_proxy" && targ.modelInfo.internalID
      ? targ.modelInfo.internalID
      : await getRequestModelLabel(targ.aiModel, targ.modelInfo.name);
  const finish = notifyModelRequest(label, model);
  return trackModelResponse(executeBrowserProvider(format, targ), finish);
}
