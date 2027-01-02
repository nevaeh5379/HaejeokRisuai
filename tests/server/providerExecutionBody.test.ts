import { describe, expect, it } from "vitest";
import {
  normalizeNodeProviderTransportRequest,
  serializeProviderRequestBody,
} from "../../shared/protocol/providerExecution.ts";
import { comfyErrorResponseSchema } from "../../shared/protocol/src/imageGeneration.ts";
import { detectPromptJSONType } from "../../frontend/ts/process/chat/prompt.ts";

describe("Node provider transport body preservation", () => {
  it("preserves standard and custom vendor fields through serialization", () => {
    const normalized = normalizeNodeProviderTransportRequest({
      format: 0,
      payload: {
        body: {
          model: "gpt-5",
          temperature: 0.7,
          stream: true,
          stream_options: { include_usage: true },
          parallel_tool_calls: false,
          reasoning_effort: "high",
          stop_sequences: ["\nUser:"],
          generationConfig: { temperature: 0.7 },
          toolConfig: { functionCallingConfig: { mode: "AUTO" } },
          custom_vendor_flag: true,
          nested_vendor_option: { tier: "priority", retries: 2 },
        },
      },
    });
    expect(normalized.error).toBeUndefined();
    const body = normalized.value?.payload.body;
    if (!body) throw new Error("Expected normalized body");
    const serialized = JSON.parse(serializeProviderRequestBody(body));

    expect(serialized.stream_options).toEqual({ include_usage: true });
    expect(serialized.parallel_tool_calls).toBe(false);
    expect(serialized.reasoning_effort).toBe("high");
    expect(serialized.stop_sequences).toEqual(["\nUser:"]);
    expect(serialized.generationConfig).toEqual({ temperature: 0.7 });
    expect(serialized.toolConfig).toEqual({
      functionCallingConfig: { mode: "AUTO" },
    });
    expect(serialized.custom_vendor_flag).toBe(true);
    expect(serialized.nested_vendor_option).toEqual({
      tier: "priority",
      retries: 2,
    });
  });

  it("rejects invalid known fields while allowing vendor extensions", () => {
    const normalized = normalizeNodeProviderTransportRequest({
      format: 0,
      payload: {
        body: { temperature: "invalid", custom_vendor_flag: true },
      },
    });
    expect(normalized.error).toBeDefined();
  });
});

describe("ComfyUI validation error parsing", () => {
  it("accepts ComfyUI validation errors with extra error fields", () => {
    const parsed = comfyErrorResponseSchema.safeParse({
      error: {
        type: "prompt_outputs_failed_validation",
        message: "Prompt outputs failed validation",
        details: "",
        extra_info: { input_name: "ckpt_name", received_value: "missing" },
      },
      node_errors: {
        "4": {
          class_type: "CheckpointLoaderSimple",
          dependent_outputs: ["9"],
          errors: [
            {
              type: "value_not_in_list",
              message: "Value not in list",
              details: "ckpt_name missing",
              extra_info: { input_name: "ckpt_name", extra_key: true },
            },
          ],
        },
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const nodeError = parsed.data.node_errors?.["4"];
    const firstError = nodeError?.errors?.[0];
    expect(firstError).toEqual({
      type: "value_not_in_list",
      extra_info: { input_name: "ckpt_name" },
    });
  });
});

describe("SillyTavern preset detection", () => {
  it("detects SillyTavern presets carrying extra third-party keys", () => {
    const stChatPreset = JSON.stringify({
      chat_completion_source: "openai",
      openai_model: "gpt-4o",
      window_size: 8192,
      prompts: [
        {
          identifier: "main",
          name: "Main Prompt",
          system_prompt: true,
          role: "system",
          content: "You are helpful.",
        },
      ],
      prompt_order: [
        {
          character_id: 100000,
          order: [{ identifier: "main", enabled: true, extra_flag: 1 }],
        },
      ],
    });
    expect(detectPromptJSONType(stChatPreset)).toBe("STCHAT");

    const stContext = JSON.stringify({
      story_string: "{{description}}",
      chat_start: "***",
      name: "Default",
    });
    expect(detectPromptJSONType(stContext)).toBe("STCONTEXT");
  });
});
