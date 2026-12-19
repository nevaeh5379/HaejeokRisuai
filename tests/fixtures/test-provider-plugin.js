//@name test_provider_plugin
//@display-name Test Provider Plugin
//@api 3.0
//@version 1.0.0
//@arg mode string Response mode: echo, fixed, stream, or error (default: echo)
//@arg response_text string Custom response or error text
//@arg delay_ms int Artificial delay in milliseconds (default: 0)
//@arg chunk_size int Character count per chunk in stream mode (default: 4)

/* global risuai */

const PROVIDER_NAME = "Test Provider";
const DEFAULT_FIXED_RESPONSE = "Test provider response";
const DEFAULT_ERROR_MESSAGE = "Simulated test provider error";
const DEFAULT_CHUNK_SIZE = 4;

/**
 * Waits for the specified duration while respecting an optional AbortSignal.
 * 지정된 시간 동안 대기하며, 선택적인 AbortSignal을 존중합니다.
 *
 * @param {number} ms - Delay duration in milliseconds. / 밀리초 단위의 대기 시간입니다.
 * @param {AbortSignal} [abortSignal] - Optional signal to cancel the wait. / 대기를 취소할 수 있는 선택적 시그널입니다.
 * @returns {Promise<void>} Resolves when the delay finishes or rejects if aborted. / 대기가 끝나면 완료되며, 중단되면 거부됩니다.
 */
function delayWithAbort(ms, abortSignal) {
  if (ms <= 0) {
    return Promise.resolve();
  }
  if (abortSignal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Extracts the latest user message text from OpenAI-formatted chat messages.
 * OpenAI 형식의 채팅 메시지 배열에서 가장 최근 사용자 메시지 텍스트를 추출합니다.
 *
 * @param {Array<{ role?: string, content?: unknown }>} messages - Prompt chat messages passed to the provider. / 프로바이더에 전달된 프롬프트 채팅 메시지 배열입니다.
 * @returns {string} The latest user message content, or an empty string if absent. / 가장 최근 사용자 메시지 내용이며, 없으면 빈 문자열을 반환합니다.
 */
function getLastUserMessage(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role === "user" && typeof message.content === "string") {
      return message.content.trim();
    }
  }
  return "";
}

/**
 * Reads and normalizes the plugin arguments into a configuration object.
 * 플러그인 인자를 읽어 설정 객체로 정규화합니다.
 *
 * @returns {Promise<{ mode: string, responseText: string, delayMs: number, chunkSize: number }>} Normalized test provider configuration. / 정규화된 테스트 프로바이더 설정 객체입니다.
 */
async function loadConfig() {
  const rawMode = String((await risuai.getArgument("mode")) ?? "")
    .trim()
    .toLowerCase();
  const mode =
    rawMode === "fixed" || rawMode === "stream" || rawMode === "error"
      ? rawMode
      : "echo";

  const responseText = String(
    (await risuai.getArgument("response_text")) ?? "",
  );

  const parsedDelay = Number(await risuai.getArgument("delay_ms"));
  const delayMs =
    Number.isFinite(parsedDelay) && parsedDelay > 0 ? parsedDelay : 0;

  const parsedChunkSize = Number(await risuai.getArgument("chunk_size"));
  const chunkSize =
    Number.isFinite(parsedChunkSize) && parsedChunkSize >= 1
      ? Math.floor(parsedChunkSize)
      : DEFAULT_CHUNK_SIZE;

  return { mode, responseText, delayMs, chunkSize };
}

/**
 * Builds the response text for echo, fixed, or stream modes.
 * echo, fixed 또는 stream 모드에서 사용할 응답 텍스트를 생성합니다.
 *
 * @param {{ mode: string, responseText: string }} config - Current plugin configuration. / 현재 플러그인 설정입니다.
 * @param {{ prompt_chat?: Array<{ role?: string, content?: unknown }> }} args - Provider invocation arguments. / 프로바이더 호출 인자입니다.
 * @returns {string} Generated response text. / 생성된 응답 텍스트입니다.
 */
function buildResponseText(config, args) {
  if (config.responseText.length > 0) {
    return config.responseText;
  }
  if (config.mode === "fixed") {
    return DEFAULT_FIXED_RESPONSE;
  }
  const lastUserMessage = getLastUserMessage(args.prompt_chat ?? []);
  return lastUserMessage.length > 0
    ? `[Test Provider] ${lastUserMessage}`
    : "[Test Provider] (empty)";
}

/**
 * Creates a ReadableStream that emits text in chunks with optional delay and abort handling.
 * 선택적인 지연 시간과 중단 처리를 포함하여 텍스트를 청크 단위로 방출하는 ReadableStream을 생성합니다.
 *
 * @param {string} text - Full text to stream. / 스트리밍할 전체 텍스트입니다.
 * @param {number} chunkSize - Number of characters per chunk. / 청크당 문자 수입니다.
 * @param {number} delayMs - Delay in milliseconds between chunks. / 청크 사이의 밀리초 단위 지연 시간입니다.
 * @param {AbortSignal} [abortSignal] - Optional signal to abort streaming. / 스트리밍을 중단할 수 있는 선택적 시그널입니다.
 * @returns {ReadableStream<string>} A string ReadableStream for RisuAI provider streaming. / RisuAI 프로바이더 스트리밍용 문자열 ReadableStream입니다.
 */
function createChunkedStream(text, chunkSize, delayMs, abortSignal) {
  return new ReadableStream({
    async start(controller) {
      try {
        for (let offset = 0; offset < text.length; offset += chunkSize) {
          if (abortSignal?.aborted) {
            controller.error(new DOMException("Aborted", "AbortError"));
            return;
          }
          if (delayMs > 0) {
            await delayWithAbort(delayMs, abortSignal);
          }
          controller.enqueue(text.slice(offset, offset + chunkSize));
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
}

/**
 * Handles AI generation requests routed to the test provider.
 * 테스트 프로바이더로 전달된 AI 생성 요청을 처리합니다.
 *
 * @param {{ prompt_chat?: Array<{ role?: string, content?: unknown }> }} args - Prompt and sampling parameters from RisuAI. / RisuAI에서 전달된 프롬프트 및 샘플링 매개변수입니다.
 * @param {AbortSignal} [abortSignal] - Optional abort signal for cancelling generation. / 생성을 취소하기 위한 선택적 중단 시그널입니다.
 * @returns {Promise<{ success: boolean, content: string | ReadableStream<string> }>} Provider response containing generated text, stream, or error. / 생성된 텍스트, 스트림 또는 오류를 담은 프로바이더 응답입니다.
 */
async function handleProviderRequest(args, abortSignal) {
  const config = await loadConfig();

  if (config.mode === "error") {
    if (config.delayMs > 0) {
      await delayWithAbort(config.delayMs, abortSignal);
    }
    return {
      success: false,
      content: config.responseText || DEFAULT_ERROR_MESSAGE,
    };
  }

  const output = buildResponseText(config, args);

  if (config.mode === "stream") {
    return {
      success: true,
      content: createChunkedStream(
        output,
        config.chunkSize,
        config.delayMs,
        abortSignal,
      ),
    };
  }

  if (config.delayMs > 0) {
    await delayWithAbort(config.delayMs, abortSignal);
  }

  return {
    success: true,
    content: output,
  };
}

/**
 * Initializes the test provider plugin and registers the custom provider.
 * 테스트 프로바이더 플러그인을 초기화하고 커스텀 프로바이더를 등록합니다.
 *
 * @returns {Promise<void>} Resolves once the provider has been registered. / 프로바이더 등록이 완료되면 해결됩니다.
 */
async function initPlugin() {
  await risuai.addProvider(PROVIDER_NAME, handleProviderRequest);
}

void initPlugin();
