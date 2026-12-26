import {
  chromium,
  firefox,
  type Browser,
  type BrowserServer,
  type BrowserType,
  type CDPSession,
  type Page,
} from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  collectLinuxProcessTreeMemory,
  type ProcessTreeMemory,
  type SupportedBrowser,
} from "./memory/procMemory.ts";
import { navigateToTargetBotAndChat } from "./memory/navigateTarget.ts";

type BrowserSelection = SupportedBrowser | "all";
type MemoryMetric = "uss" | "pss" | "rss";

interface CliOptions {
  url: string;
  password: string | undefined;
  bot: string | undefined;
  chat: string | undefined;
  browser: BrowserSelection;
  metric: MemoryMetric;
  budgetMb: number;
  settleMs: number;
  timeoutMs: number;
  headed: boolean;
  skipSetup: boolean;
  snapshotDir: string | undefined;
  jsonOut: string | undefined;
}

interface ResourceSummary {
  totalTransferBytes: number;
  totalDecodedBytes: number;
  scriptDecodedBytes: number;
  wasmDecodedBytes: number;
  imageDecodedBytes: number;
  otherDecodedBytes: number;
  resourceCount: number;
}

interface PageDomTelemetry {
  domNodeCount: number;
  imgCount: number;
  imgEstimatedBitmapBytes: number;
  canvasCount: number;
  canvasEstimatedBitmapBytes: number;
  resourceSummary: ResourceSummary;
  uaSpecificMemoryBytes: number | null;
}

interface ChromiumCdpMetrics {
  beforeGc: {
    jsHeapUsedBytes: number;
    jsHeapTotalBytes: number;
  };
  afterGc: {
    jsHeapUsedBytes: number;
    jsHeapTotalBytes: number;
  };
  domDocuments: number;
  domNodes: number;
  jsEventListeners: number;
  snapshotPath: string | null;
}

interface BrowserMeasurementResult {
  browser: SupportedBrowser;
  url: string;
  botOpened: string | null;
  chatOpened: string | null;
  loadTimeMs: number;
  passwordSubmitted: boolean;
  processMemory: ProcessTreeMemory | null;
  domTelemetry: PageDomTelemetry;
  cdpMetrics: ChromiumCdpMetrics | null;
  metric: MemoryMetric;
  measuredPrimaryMb: number;
  budgetMb: number;
  passed: boolean;
}

interface AuthLoopState {
  passwordSubmitted: boolean;
  lastPasswordSubmitAt: number;
}

const DomMediaSchema = z.object({
  domNodeCount: z.number(),
  imgCount: z.number(),
  imgEstimatedBitmapBytes: z.number(),
  canvasCount: z.number(),
  canvasEstimatedBitmapBytes: z.number(),
});

const ResourceEntrySchema = z.object({
  name: z.string(),
  initiatorType: z.string(),
  transferSize: z.number(),
  decodedBodySize: z.number(),
});

const CdpMetricsResponseSchema = z.object({
  metrics: z.array(
    z.object({
      name: z.string(),
      value: z.number(),
    }),
  ),
});

const CdpDomCountersSchema = z.object({
  documents: z.number(),
  nodes: z.number(),
  jsEventListeners: z.number(),
});

const CdpHeapChunkSchema = z.object({
  chunk: z.string(),
});

/**
 * Formats a byte count into a human-readable megabyte string.
 *
 * 바이트 수치를 사람이 읽기 쉬운 메가바이트(MB) 문자열로 변환함.
 *
 * @param bytes - Memory size in bytes. 바이트 단위의 메모리 크기.
 * @returns Formatted megabyte string. 포맷된 메가바이트 문자열.
 */
function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Converts a byte count to megabytes rounded to two decimal places.
 *
 * 바이트 수치를 소수점 둘째 자리까지 반올림한 메가바이트 숫자로 변환함.
 *
 * @param bytes - Memory size in bytes. 바이트 단위의 메모리 크기.
 * @returns Size in megabytes. 메가바이트 단위 크기.
 */
function toMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

/**
 * Sleeps for the specified duration in milliseconds.
 *
 * 지정한 밀리초 동안 대기함.
 *
 * @param ms - Wait duration in milliseconds. 대기 시간(밀리초).
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

/**
 * Prints CLI usage instructions to stdout.
 *
 * CLI 사용법 안내를 표준 출력으로 출력함.
 */
function printHelp(): void {
  console.log(`Usage:
  pnpm measure:memory --url <URL> [options]

Options:
  --url <url>           Target RisuAI URL (or env RISU_MEMORY_URL)
  --password <pw>       Node server password (or env RISU_PASSWORD; "" allowed)
  --bot <name>          Open a specific bot/character by name (or env RISU_MEMORY_BOT)
  --chat <name>         Open a specific chat by name inside --bot (or env RISU_MEMORY_CHAT)
  --browser <target>    chromium | firefox | all (default: all)
  --metric <kind>       uss | pss | rss for budget check (default: uss)
  --budget-mb <num>     Memory budget in MB (default: 150)
  --settle-ms <num>     Wait time after UI loads in ms (default: 3000)
  --timeout-ms <num>    Startup timeout in ms (default: 60000)
  --headed              Run with a visible browser window
  --no-skip-setup       Do not auto-click Legal Accept / Setup Skip
  --snapshot <dir>      Save Chromium .heapsnapshot file into directory
  --json <path>         Write full JSON report to path
  -h, --help            Show this help message

Example:
  RISU_PASSWORD="secret" pnpm measure:memory --url http://localhost:6001 --browser all`);
}

/**
 * Parses a non-negative numeric CLI option value with a fallback default.
 *
 * 기본값이 있는 비음수 CLI 숫자 옵션을 파싱함.
 *
 * @param flag - Option flag name for error reporting. 오류 표시에 사용할 옵션 이름.
 * @param raw - Raw string value from argv. argv에서 읽은 원본 문자열 값.
 * @param fallback - Default number when option is omitted. 옵션이 생략되었을 때의 기본값.
 * @returns Parsed finite non-negative number. 파싱된 유한 비음수 숫자.
 */
function parseNonNegativeNumber(
  flag: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid numeric value for ${flag}: ${raw}`);
  }
  return parsed;
}

/**
 * Validates and narrows the `--browser` CLI option value.
 *
 * `--browser` CLI 옵션 값을 검증하고 허용된 브라우저 선택 타입으로 좁힘.
 *
 * @param raw - Raw browser option string. 원본 브라우저 옵션 문자열.
 * @returns Validated browser selection. 검증된 브라우저 선택 값.
 */
function parseBrowserSelection(raw: string | undefined): BrowserSelection {
  if (raw === undefined) return "all";
  if (raw === "chromium" || raw === "firefox" || raw === "all") {
    return raw;
  }
  throw new Error(
    `Invalid --browser value: ${raw} (expected chromium, firefox, or all)`,
  );
}

/**
 * Validates and narrows the `--metric` CLI option value.
 *
 * `--metric` CLI 옵션 값을 검증하고 허용된 메모리 지표 타입으로 좁힘.
 *
 * @param raw - Raw metric option string. 원본 지표 옵션 문자열.
 * @returns Validated memory metric kind. 검증된 메모리 지표 종류.
 */
function parseMemoryMetric(raw: string | undefined): MemoryMetric {
  if (raw === undefined) return "uss";
  if (raw === "uss" || raw === "pss" || raw === "rss") {
    return raw;
  }
  throw new Error(
    `Invalid --metric value: ${raw} (expected uss, pss, or rss)`,
  );
}

/**
 * Parses command-line arguments and environment variables into {@link CliOptions}.
 *
 * 명령줄 인자와 환경변수를 파싱하여 {@link CliOptions}로 변환함.
 *
 * @param argv - Raw CLI arguments excluding node and script path. node와 스크립트 경로를 제외한 CLI 인자 목록.
 * @returns Parsed CLI options or null when help was requested. 파싱된 옵션 객체 또는 도움말 출력 시 null.
 */
function parseCliArgs(argv: readonly string[]): CliOptions | null {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      url: { type: "string" },
      password: { type: "string" },
      bot: { type: "string" },
      chat: { type: "string" },
      browser: { type: "string" },
      metric: { type: "string" },
      "budget-mb": { type: "string" },
      "settle-ms": { type: "string" },
      "timeout-ms": { type: "string" },
      headed: { type: "boolean", default: false },
      "no-skip-setup": { type: "boolean", default: false },
      snapshot: { type: "string" },
      json: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    printHelp();
    return null;
  }

  const url = values.url ?? positionals[0] ?? process.env.RISU_MEMORY_URL;
  if (!url) {
    throw new Error(
      "Target URL is required. Pass --url <URL> or set RISU_MEMORY_URL.",
    );
  }
  new URL(url);

  return {
    url,
    password: values.password ?? process.env.RISU_PASSWORD,
    bot: values.bot ?? process.env.RISU_MEMORY_BOT,
    chat: values.chat ?? process.env.RISU_MEMORY_CHAT,
    browser: parseBrowserSelection(values.browser),
    metric: parseMemoryMetric(values.metric),
    budgetMb: parseNonNegativeNumber("--budget-mb", values["budget-mb"], 150),
    settleMs: parseNonNegativeNumber("--settle-ms", values["settle-ms"], 3000),
    timeoutMs: parseNonNegativeNumber(
      "--timeout-ms",
      values["timeout-ms"],
      60_000,
    ),
    headed: values.headed,
    skipSetup: !values["no-skip-setup"],
    snapshotDir: values.snapshot,
    jsonOut: values.json,
  };
}

/**
 * Checks whether any of the provided locators is currently visible on the page.
 *
 * 전달된 로케이터 중 하나라도 현재 페이지에 표시되어 있는지 확인함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @param selectors - CSS selectors indicating the main UI is ready. 메인 UI 준비 완료를 나타내는 CSS 선택자 목록.
 * @returns True if any selector is visible. 하나라도 보이면 true.
 */
async function isMainUiReady(
  page: Page,
  selectors: readonly string[],
): Promise<boolean> {
  for (const selector of selectors) {
    if (
      await page
        .locator(selector)
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Handles the `#alert-input` node password prompt when visible.
 *
 * `#alert-input` 노드 서버 비밀번호 입력 창이 표시되면 비밀번호를 제출함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @param password - Optional configured password. 선택적 설정 비밀번호.
 * @param state - Mutable authentication loop state. 인증 대기 루프의 가변 상태.
 * @returns True if the prompt is currently visible. 입력 창이 현재 표시 중이면 true.
 */
async function handleAlertInputPrompt(
  page: Page,
  password: string | undefined,
  state: AuthLoopState,
): Promise<boolean> {
  const alertInput = page.locator("#alert-input").first();
  if (!(await alertInput.isVisible().catch(() => false))) {
    return false;
  }

  if (password === undefined) {
    throw new Error(
      "Password prompt (#alert-input) appeared, but no password was provided. Set RISU_PASSWORD or pass --password (empty string \"\" is allowed).",
    );
  }
  if (state.passwordSubmitted && Date.now() - state.lastPasswordSubmitAt > 1500) {
    throw new Error(
      "Password prompt (#alert-input) reappeared after submission. Check whether the password is correct.",
    );
  }
  if (state.passwordSubmitted) {
    return true;
  }

  await alertInput.fill(password);
  const okButton = page.getByRole("button", { name: "OK", exact: true }).first();
  if (await okButton.isVisible().catch(() => false)) {
    await okButton.click();
  } else {
    await alertInput.press("Enter");
  }
  state.passwordSubmitted = true;
  state.lastPasswordSubmitAt = Date.now();
  await sleep(500);
  return true;
}

/**
 * Handles a standard `input[type="password"]` field when visible before authentication.
 *
 * 인증 전 `input[type="password"]` 입력란이 표시되면 비밀번호를 제출함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @param password - Optional configured password. 선택적 설정 비밀번호.
 * @param state - Mutable authentication loop state. 인증 대기 루프의 가변 상태.
 * @returns True if a password was submitted during this step. 이번 단계에서 비밀번호를 제출했으면 true.
 */
async function handlePasswordFieldPrompt(
  page: Page,
  password: string | undefined,
  state: AuthLoopState,
): Promise<boolean> {
  if (state.passwordSubmitted) return false;
  const passwordField = page.locator('input[type="password"]').first();
  if (!(await passwordField.isVisible().catch(() => false))) {
    return false;
  }
  if (password === undefined) {
    throw new Error(
      "Password input appeared, but no password was provided. Set RISU_PASSWORD or pass --password (empty string \"\" is allowed).",
    );
  }
  await passwordField.fill(password);
  await passwordField.press("Enter");
  state.passwordSubmitted = true;
  state.lastPasswordSubmitAt = Date.now();
  await sleep(500);
  return true;
}

/**
 * Clicks optional legal acceptance or initial setup skip buttons when present.
 *
 * 약관 동의 또는 초기 설정 건너뛰기 버튼이 표시되면 자동으로 클릭함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @returns True if a button was clicked. 버튼을 클릭했으면 true.
 */
async function tryDismissSetupPrompts(page: Page): Promise<boolean> {
  const acceptButton = page
    .getByRole("button", { name: "Accept", exact: true })
    .first();
  if (await acceptButton.isVisible().catch(() => false)) {
    await acceptButton.click().catch(() => undefined);
    await sleep(300);
    return true;
  }

  const skipButton = page.getByTestId("setup-skip-button").first();
  if (await skipButton.isVisible().catch(() => false)) {
    await skipButton.click().catch(() => undefined);
    await sleep(300);
    return true;
  }

  return false;
}

/**
 * Navigates to the RisuAI URL, handles optional password or onboarding prompts, and waits for the main UI.
 *
 * RisuAI URL로 이동해 비밀번호 입력이나 초기 설정 팝업을 처리하고 메인 UI가 준비될 때까지 대기함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @param options - Parsed CLI options. 파싱된 CLI 옵션.
 * @returns Whether a password prompt was submitted and total load duration in ms. 비밀번호 제출 여부 및 총 로딩 시간(ms).
 */
async function openAndAuthenticate(
  page: Page,
  options: CliOptions,
): Promise<{ passwordSubmitted: boolean; loadTimeMs: number }> {
  const startedAt = Date.now();
  const mainUiSelectors = [
    '[data-testid="char-create-button"]',
    "[data-char-id]",
    '[data-testid="chat-input"]',
  ] as const;

  await page.goto(options.url, {
    waitUntil: "domcontentloaded",
    timeout: options.timeoutMs,
  });

  const state: AuthLoopState = {
    passwordSubmitted: false,
    lastPasswordSubmitAt: 0,
  };

  while (Date.now() - startedAt < options.timeoutMs) {
    const alertVisible = await handleAlertInputPrompt(
      page,
      options.password,
      state,
    );
    if (alertVisible) {
      await sleep(250);
      continue;
    }

    if (await handlePasswordFieldPrompt(page, options.password, state)) {
      continue;
    }

    if (options.skipSetup && (await tryDismissSetupPrompts(page))) {
      continue;
    }

    if (await isMainUiReady(page, mainUiSelectors)) {
      return {
        passwordSubmitted: state.passwordSubmitted,
        loadTimeMs: Date.now() - startedAt,
      };
    }

    await sleep(250);
  }

  throw new Error(
    `Timed out after ${options.timeoutMs}ms waiting for RisuAI main UI at ${options.url}.`,
  );
}

/**
 * Categorizes resource timing entries into script, WASM, image, and other byte totals.
 *
 * 리소스 타이밍 항목을 스크립트, WASM, 이미지, 기타 바이트 합계로 분류 집계함.
 *
 * @param entries - Validated resource timing entries. 검증된 리소스 타이밍 항목 목록.
 * @returns Aggregated {@link ResourceSummary}. 집계된 {@link ResourceSummary}.
 */
function summarizeResources(
  entries: readonly z.infer<typeof ResourceEntrySchema>[],
): ResourceSummary {
  const summary: ResourceSummary = {
    totalTransferBytes: 0,
    totalDecodedBytes: 0,
    scriptDecodedBytes: 0,
    wasmDecodedBytes: 0,
    imageDecodedBytes: 0,
    otherDecodedBytes: 0,
    resourceCount: entries.length,
  };

  for (const entry of entries) {
    summary.totalTransferBytes += entry.transferSize;
    summary.totalDecodedBytes += entry.decodedBodySize;

    const lowerName = entry.name.toLowerCase();
    if (lowerName.endsWith(".wasm") || lowerName.includes(".wasm?")) {
      summary.wasmDecodedBytes += entry.decodedBodySize;
    } else if (
      entry.initiatorType === "script" ||
      lowerName.endsWith(".js") ||
      lowerName.endsWith(".mjs")
    ) {
      summary.scriptDecodedBytes += entry.decodedBodySize;
    } else if (
      entry.initiatorType === "img" ||
      /\.(png|jpe?g|webp|gif|avif|svg)(\?|$)/.test(lowerName)
    ) {
      summary.imageDecodedBytes += entry.decodedBodySize;
    } else {
      summary.otherDecodedBytes += entry.decodedBodySize;
    }
  }

  return summary;
}

/**
 * Reads `performance.measureUserAgentSpecificMemory()` when the page is cross-origin isolated.
 *
 * 페이지가 교차 출처 격리 상태일 때 `performance.measureUserAgentSpecificMemory()` 값을 읽어옴.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @returns Total bytes reported by the browser or null when unavailable. 브라우저가 보고한 바이트 또는 미지원 시 null.
 */
async function readUaSpecificMemoryBytes(page: Page): Promise<number | null> {
  const raw: unknown = await page.evaluate(async () => {
    if (
      !("measureUserAgentSpecificMemory" in performance) ||
      typeof performance.measureUserAgentSpecificMemory !== "function" ||
      !globalThis.crossOriginIsolated
    ) {
      return null;
    }
    try {
      const result: unknown =
        await performance.measureUserAgentSpecificMemory();
      if (
        typeof result === "object" &&
        result !== null &&
        "bytes" in result &&
        typeof result.bytes === "number"
      ) {
        return result.bytes;
      }
      return null;
    } catch {
      return null;
    }
  });
  return z.number().nullable().parse(raw);
}

/**
 * Collects DOM, decoded image/canvas bitmap estimates, and resource timing sizes from the page.
 *
 * 페이지 내부에서 DOM 개수, 디코딩된 이미지/캔버스 비트맵 추정 크기, 리소스 타이밍 크기를 수집함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @returns Validated {@link PageDomTelemetry} payload. 검증된 {@link PageDomTelemetry} 결과.
 */
async function collectPageDomTelemetry(page: Page): Promise<PageDomTelemetry> {
  const rawDomMedia: unknown = await page.evaluate(() => {
    const images = Array.from(document.querySelectorAll("img"));
    const imgEstimatedBitmapBytes = images.reduce((sum, img) => {
      if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
        return sum + img.naturalWidth * img.naturalHeight * 4;
      }
      return sum;
    }, 0);

    const canvases = Array.from(document.querySelectorAll("canvas"));
    const canvasEstimatedBitmapBytes = canvases.reduce(
      (sum, canvas) => sum + canvas.width * canvas.height * 4,
      0,
    );

    return {
      domNodeCount: document.querySelectorAll("*").length,
      imgCount: images.length,
      imgEstimatedBitmapBytes,
      canvasCount: canvases.length,
      canvasEstimatedBitmapBytes,
    };
  });

  const rawResources: unknown = await page.evaluate(() => {
    const items: Array<{
      name: string;
      initiatorType: string;
      transferSize: number;
      decodedBodySize: number;
    }> = [];
    for (const entry of performance.getEntriesByType("resource")) {
      if (!(entry instanceof PerformanceResourceTiming)) continue;
      items.push({
        name: entry.name,
        initiatorType: entry.initiatorType,
        transferSize: entry.transferSize || 0,
        decodedBodySize: entry.decodedBodySize || 0,
      });
    }
    return items;
  });

  const domMedia = DomMediaSchema.parse(rawDomMedia);
  const resourceEntries = z.array(ResourceEntrySchema).parse(rawResources);
  const uaSpecificMemoryBytes = await readUaSpecificMemoryBytes(page);

  return {
    ...domMedia,
    resourceSummary: summarizeResources(resourceEntries),
    uaSpecificMemoryBytes,
  };
}

/**
 * Reads JS heap used and total sizes from a Chromium CDP session.
 *
 * Chromium CDP 세션에서 JS 힙 사용량과 전체 힙 크기를 읽어옴.
 *
 * @param cdp - Active Chromium CDP session. 활성 Chromium CDP 세션.
 * @returns Used and total JS heap bytes. 사용 중 및 전체 JS 힙 바이트.
 */
async function readCdpHeapMetrics(
  cdp: CDPSession,
): Promise<{ jsHeapUsedBytes: number; jsHeapTotalBytes: number }> {
  const rawResponse: unknown = await cdp.send("Performance.getMetrics");
  const parsed = CdpMetricsResponseSchema.parse(rawResponse);
  let jsHeapUsedBytes = 0;
  let jsHeapTotalBytes = 0;
  for (const metric of parsed.metrics) {
    if (metric.name === "JSHeapUsedSize") jsHeapUsedBytes = metric.value;
    if (metric.name === "JSHeapTotalSize") jsHeapTotalBytes = metric.value;
  }
  return { jsHeapUsedBytes, jsHeapTotalBytes };
}

/**
 * Captures a Chromium heap snapshot to disk using CDP `HeapProfiler.takeHeapSnapshot`.
 *
 * CDP `HeapProfiler.takeHeapSnapshot`을 사용하여 Chromium 힙 스냅샷을 디스크에 저장함.
 *
 * @param cdp - Active Chromium CDP session. 활성 Chromium CDP 세션.
 * @param snapshotDir - Destination directory for the snapshot file. 스냅샷 파일을 저장할 디렉터리.
 * @returns Absolute path of the written `.heapsnapshot` file. 저장된 `.heapsnapshot` 파일의 절대 경로.
 */
async function saveChromiumHeapSnapshot(
  cdp: CDPSession,
  snapshotDir: string,
): Promise<string> {
  const resolvedDir = resolve(snapshotDir);
  await mkdir(resolvedDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filePath = resolve(resolvedDir, `chromium-${timestamp}.heapsnapshot`);
  const stream = createWriteStream(filePath, { encoding: "utf8" });

  const onChunk = (payload: unknown): void => {
    const parsed = CdpHeapChunkSchema.safeParse(payload);
    if (parsed.success) {
      stream.write(parsed.data.chunk);
    }
  };

  cdp.on("HeapProfiler.addHeapSnapshotChunk", onChunk);
  try {
    await cdp.send("HeapProfiler.takeHeapSnapshot", {
      reportProgress: false,
    });
  } finally {
    cdp.off("HeapProfiler.addHeapSnapshotChunk", onChunk);
    await new Promise<void>((resolveStream, rejectStream) => {
      stream.end(() => {
        resolveStream();
      });
      stream.once("error", rejectStream);
    });
  }

  return filePath;
}

/**
 * Collects Chromium-specific CDP memory metrics and optional heap snapshot.
 *
 * Chromium 전용 CDP 메모리 지표와 선택적 힙 스냅샷을 수집함.
 *
 * @param page - Playwright page running in Chromium. Chromium에서 실행 중인 Playwright 페이지.
 * @param snapshotDir - Optional snapshot output directory. 선택적 스냅샷 출력 디렉터리.
 * @returns Structured Chromium CDP metrics. 구조화된 Chromium CDP 지표.
 */
async function collectChromiumCdpMetrics(
  page: Page,
  snapshotDir: string | undefined,
): Promise<ChromiumCdpMetrics> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");

    const beforeGc = await readCdpHeapMetrics(cdp);
    await cdp.send("HeapProfiler.collectGarbage");
    await sleep(300);
    const afterGc = await readCdpHeapMetrics(cdp);

    const rawDomCounters: unknown = await cdp.send("Memory.getDOMCounters");
    const domCounters = CdpDomCountersSchema.parse(rawDomCounters);

    const snapshotPath = snapshotDir
      ? await saveChromiumHeapSnapshot(cdp, snapshotDir)
      : null;

    return {
      beforeGc,
      afterGc,
      domDocuments: domCounters.documents,
      domNodes: domCounters.nodes,
      jsEventListeners: domCounters.jsEventListeners,
      snapshotPath,
    };
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/**
 * Resolves the Playwright {@link BrowserType} for a given browser name.
 *
 * 지정된 브라우저 이름에 해당하는 Playwright {@link BrowserType}을 반환함.
 *
 * @param browserName - Target browser name. 대상 브라우저 이름.
 * @returns Playwright browser launcher. Playwright 브라우저 런처.
 */
function getBrowserType(browserName: SupportedBrowser): BrowserType {
  return browserName === "chromium" ? chromium : firefox;
}

/**
 * Selects the primary memory metric in bytes used for budget comparison.
 *
 * 메모리 예산 판정에 사용할 대표 메모리 수치(바이트)를 선택함.
 *
 * @param processMemory - OS process tree memory snapshot. OS 프로세스 트리 메모리 스냅샷.
 * @param domTelemetry - Page DOM and resource telemetry. 페이지 DOM 및 리소스 텔레메트리.
 * @param cdpMetrics - Optional Chromium CDP metrics. 선택적 Chromium CDP 지표.
 * @param metric - Selected Linux process memory metric. 선택된 리눅스 프로세스 메모리 지표.
 * @returns Primary memory size in bytes. 대표 메모리 크기(바이트).
 */
function resolvePrimaryMemoryBytes(
  processMemory: ProcessTreeMemory | null,
  domTelemetry: PageDomTelemetry,
  cdpMetrics: ChromiumCdpMetrics | null,
  metric: MemoryMetric,
): number {
  const proc = processMemory?.contentProcess;
  if (proc) {
    if (metric === "rss") return proc.rssBytes;
    if (metric === "pss") return proc.pssBytes;
    return proc.ussBytes;
  }
  return (
    domTelemetry.uaSpecificMemoryBytes ??
    cdpMetrics?.afterGc.jsHeapTotalBytes ??
    0
  );
}

/**
 * Runs a full startup memory measurement pass for one browser engine.
 *
 * 단일 브라우저 엔진에 대해 전체 초기 접속 메모리 측정을 수행함.
 *
 * @param browserName - Target browser engine. 대상 브라우저 엔진.
 * @param options - Parsed CLI options. 파싱된 CLI 옵션.
 * @returns Complete measurement report for the browser. 해당 브라우저의 전체 측정 리포트.
 */
async function measureBrowser(
  browserName: SupportedBrowser,
  options: CliOptions,
): Promise<BrowserMeasurementResult> {
  const browserType = getBrowserType(browserName);
  const server: BrowserServer = await browserType.launchServer({
    headless: !options.headed,
  });

  let browser: Browser | null = null;
  try {
    const rootPid = server.process()?.pid ?? null;
    browser = await browserType.connect(server.wsEndpoint());
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const { passwordSubmitted, loadTimeMs } = await openAndAuthenticate(page, options);
    const { botOpened, chatOpened } = await navigateToTargetBotAndChat(page, {
      bot: options.bot,
      chat: options.chat,
      timeoutMs: options.timeoutMs,
    });
    await sleep(options.settleMs);
    const cdpMetrics =
      browserName === "chromium"
        ? await collectChromiumCdpMetrics(page, options.snapshotDir)
        : null;
    const domTelemetry = await collectPageDomTelemetry(page);
    const processMemory =
      rootPid !== null ? await collectLinuxProcessTreeMemory(rootPid, browserName) : null;
    const measuredPrimaryMb = toMb(
      resolvePrimaryMemoryBytes(processMemory, domTelemetry, cdpMetrics, options.metric),
    );
    await context.close();

    return {
      browser: browserName,
      url: options.url,
      botOpened,
      chatOpened,
      loadTimeMs,
      passwordSubmitted,
      processMemory,
      domTelemetry,
      cdpMetrics,
      metric: options.metric,
      measuredPrimaryMb,
      budgetMb: options.budgetMb,
      passed: measuredPrimaryMb <= options.budgetMb,
    };
  } finally {
    await browser?.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

/**
 * Prints OS process memory breakdown when available.
 *
 * 사용 가능한 경우 OS 프로세스 메모리 세부 내역을 출력함.
 *
 * @param processMemory - Optional process tree memory snapshot. 선택적 프로세스 트리 메모리 스냅샷.
 */
function printProcessMemory(processMemory: ProcessTreeMemory | null): void {
  if (!processMemory) return;
  const { contentProcess } = processMemory;
  if (contentProcess) {
    console.log(
      `Content Process (${contentProcess.role}, pid ${contentProcess.pid}): RSS ${formatMb(contentProcess.rssBytes)} | PSS ${formatMb(contentProcess.pssBytes)} | USS ${formatMb(contentProcess.ussBytes)}`,
    );
  }
  console.log(
    `Browser Tree (${processMemory.processCount} procs): RSS ${formatMb(processMemory.totalRssBytes)} | PSS ${formatMb(processMemory.totalPssBytes)} | USS ${formatMb(processMemory.totalUssBytes)}`,
  );
}

/**
 * Prints Chromium CDP heap and DOM counter metrics when available.
 *
 * 사용 가능한 경우 Chromium CDP 힙 및 DOM 카운터 지표를 출력함.
 *
 * @param cdpMetrics - Optional Chromium CDP metrics. 선택적 Chromium CDP 지표.
 */
function printCdpMetrics(cdpMetrics: ChromiumCdpMetrics | null): void {
  if (!cdpMetrics) return;
  console.log(
    `JS Heap (Before GC): Used ${formatMb(cdpMetrics.beforeGc.jsHeapUsedBytes)} / Total ${formatMb(cdpMetrics.beforeGc.jsHeapTotalBytes)}`,
  );
  console.log(
    `JS Heap (After GC):  Used ${formatMb(cdpMetrics.afterGc.jsHeapUsedBytes)} / Total ${formatMb(cdpMetrics.afterGc.jsHeapTotalBytes)}`,
  );
  console.log(
    `CDP Counters: Documents ${cdpMetrics.domDocuments} | Nodes ${cdpMetrics.domNodes} | Listeners ${cdpMetrics.jsEventListeners}`,
  );
  if (cdpMetrics.snapshotPath) {
    console.log(`Heap Snapshot: ${cdpMetrics.snapshotPath}`);
  }
}

/**
 * Prints a concise human-readable report for a single browser measurement.
 *
 * 단일 브라우저 측정 결과를 사람이 읽기 쉬운 요약 형태로 출력함.
 *
 * @param result - Measurement result to display. 출력할 측정 결과.
 */
function printBrowserReport(result: BrowserMeasurementResult): void {
  const status = result.passed ? "PASS" : "FAIL";
  console.log(`\n=== [${result.browser.toUpperCase()}] ${status} ===`);
  console.log(`URL: ${result.url}`);
  if (result.botOpened || result.chatOpened) {
    console.log(
      `Target: Bot "${result.botOpened ?? "-"}" | Chat "${result.chatOpened ?? "(default)"}"`,
    );
  }
  console.log(
    `Load Time: ${result.loadTimeMs} ms | Password Submitted: ${result.passwordSubmitted ? "yes" : "no"}`,
  );

  printProcessMemory(result.processMemory);
  printCdpMetrics(result.cdpMetrics);

  const { domTelemetry } = result;
  console.log(
    `DOM/Media: Nodes ${domTelemetry.domNodeCount} | <img> ${domTelemetry.imgCount} (~${formatMb(domTelemetry.imgEstimatedBitmapBytes)} decoded) | <canvas> ${domTelemetry.canvasCount} (~${formatMb(domTelemetry.canvasEstimatedBitmapBytes)})`,
  );
  console.log(
    `Resources (${domTelemetry.resourceSummary.resourceCount}): Transfer ${formatMb(domTelemetry.resourceSummary.totalTransferBytes)} | Decoded ${formatMb(domTelemetry.resourceSummary.totalDecodedBytes)} (JS ${formatMb(domTelemetry.resourceSummary.scriptDecodedBytes)}, WASM ${formatMb(domTelemetry.resourceSummary.wasmDecodedBytes)}, Img ${formatMb(domTelemetry.resourceSummary.imageDecodedBytes)})`,
  );
  if (domTelemetry.uaSpecificMemoryBytes !== null) {
    console.log(
      `UA Specific Memory: ${formatMb(domTelemetry.uaSpecificMemoryBytes)}`,
    );
  }
  console.log(
    `Target Budget Check (${result.metric.toUpperCase()}): ${result.measuredPrimaryMb.toFixed(2)} MB / ${result.budgetMb} MB -> ${status}`,
  );
}

/**
 * Entry point for the memory benchmark CLI script.
 *
 * 메모리 벤치마크 CLI 스크립트의 진입점.
 */
async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  if (!options) return;

  const targets: readonly SupportedBrowser[] =
    options.browser === "all" ? ["chromium", "firefox"] : [options.browser];

  const results: BrowserMeasurementResult[] = [];
  for (const browserName of targets) {
    console.log(
      `[measure-memory] Launching ${browserName} -> ${options.url} ...`,
    );
    const result = await measureBrowser(browserName, options);
    printBrowserReport(result);
    results.push(result);
  }

  if (options.jsonOut) {
    const outPath = resolve(options.jsonOut);
    await writeFile(outPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
    console.log(`\nJSON report saved to ${outPath}`);
  }

  if (!results.every((item) => item.passed)) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(
    "[measure-memory] Error:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
