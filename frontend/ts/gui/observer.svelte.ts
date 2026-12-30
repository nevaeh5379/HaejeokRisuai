import { downloadFile, globalFetch } from "../core/globalApi.svelte";
import { z } from "zod";

let bgmElement: HTMLAudioElement | null = null;
const observedNodes = new WeakSet<HTMLElement>();

/**
 * Opens the floating code context menu with copy and download actions.
 * 복사 및 다운로드 동작을 담은 코드 컨텍스트 메뉴를 연다.
 *
 * @param node - Highlighted code element. 하이라이트된 코드 요소.
 * @param hlLang - Language suffix for the downloaded file. 다운로드 파일명 접미사 언어.
 * @param event - Triggering context menu event. 메뉴를 트리거한 컨텍스트 메뉴 이벤트.
 */
function openCodeContextMenu(
  node: HTMLElement,
  hlLang: string,
  event: MouseEvent,
) {
  const prevContextMenu = document.getElementById("code-contextmenu");
  if (prevContextMenu) prevContextMenu.remove();

  const menu = document.createElement("div");
  menu.id = "code-contextmenu";
  menu.setAttribute(
    "class",
    "fixed z-[960] min-w-[160px] py-2 bg-gray-800 rounded-lg border border-gray-700",
  );

  const copyOption = document.createElement("div");
  copyOption.textContent = "Copy";
  copyOption.setAttribute(
    "class",
    "px-4 py-2 text-sm text-gray-300 hover:bg-gray-700 cursor-pointer",
  );
  copyOption.addEventListener("click", () => {
    void navigator.clipboard.writeText(node.textContent);
    menu.remove();
  });

  const downloadOption = document.createElement("div");
  downloadOption.textContent = "Download";
  downloadOption.setAttribute(
    "class",
    "px-4 py-2 text-sm text-gray-300 hover:bg-gray-700 cursor-pointer",
  );
  downloadOption.addEventListener("click", () => {
    void downloadAndCloseMenu(node, hlLang, menu);
  });

  menu.appendChild(copyOption);
  menu.appendChild(downloadOption);

  menu.style.left = event.clientX + "px";
  menu.style.top = event.clientY + "px";

  document.body.appendChild(menu);

  document.addEventListener(
    "click",
    () => {
      menu.remove();
    },
    { once: true },
  );
}

/**
 * Downloads the observed code node content and closes the menu afterwards.
 * 관찰된 코드 노드 내용을 다운로드한 후 메뉴를 닫는다.
 *
 * @param node - Highlighted code element. 하이라이트된 코드 요소.
 * @param hlLang - Language suffix for the downloaded file. 다운로드 파일명 접미사 언어.
 * @param menu - Context menu element to remove. 제거할 컨텍스트 메뉴 요소.
 */
async function downloadAndCloseMenu(
  node: HTMLElement,
  hlLang: string,
  menu: HTMLElement,
) {
  await downloadFile("code." + hlLang, node.textContent);
  menu.remove();
}

/**
 * Handles a `risu-ctrl` attribute value, starting BGM playback when requested.
 * `risu-ctrl` 속성 값을 처리하며 요청 시 BGM 재생을 시작한다.
 *
 * @param ctrlName - Raw attribute value. 원본 속성 값.
 */
function handleRisuControl(ctrlName: string) {
  const split = ctrlName.split("___");
  if (split[0] !== "bgm") return;

  const volume = split[1] === "auto" ? 0.5 : parseFloat(split[1]);
  if (bgmElement) return;

  const audio = new Audio(split[2]);
  bgmElement = audio;
  audio.volume = volume;
  audio.addEventListener("ended", () => {
    audio.remove();
    if (bgmElement === audio) bgmElement = null;
  });
  void audio.play();
}

/**
 * Observes a DOM node once and wires its highlight/control behaviors.
 * DOM 노드를 한 번 관찰하고 하이라이트/컨트롤 동작을 연결한다.
 *
 * @param node - Element to observe. 관찰할 요소.
 */
function nodeObserve(node: HTMLElement) {
  if (observedNodes.has(node)) return;

  const hlLang = node.getAttribute("x-hl-lang");
  const ctrlName = node.getAttribute("risu-ctrl");
  if (!hlLang && !ctrlName) return;

  observedNodes.add(node);

  if (hlLang) {
    node.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openCodeContextMenu(node, hlLang, e);
    });
  }

  if (ctrlName) handleRisuControl(ctrlName);
}

export function startObserveDom() {
  //For codeblock we are using MutationObserver since it doesn't appear well
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (
        mutation.type === "attributes" &&
        mutation.target instanceof HTMLElement
      ) {
        nodeObserve(mutation.target);
      }

      mutation.addedNodes.forEach((node) => {
        if (node instanceof HTMLElement) {
          nodeObserve(node);
          node
            .querySelectorAll<HTMLElement>("[x-hl-lang], [risu-ctrl]")
            .forEach(nodeObserve);
        }
      });
    });
  });

  document
    .querySelectorAll<HTMLElement>("[x-hl-lang], [risu-ctrl]")
    .forEach(nodeObserve);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["x-hl-lang", "risu-ctrl"],
  });
}

let claudeObserverRunning = false;
let claudeObserverTimer: ReturnType<typeof setInterval> | null = null;
let lastClaudeObserverLoad = 0;
let lastClaudeRequestTimes = 0;
const claudeObserverPayloadSchema = z.strictObject({
  max_tokens: z.number().optional(),
});
type ClaudeObserverPayload = z.infer<typeof claudeObserverPayloadSchema>;

let lastClaudeObserverPayload: ClaudeObserverPayload | null = null;
let lastClaudeObserverHeaders: { [key: string]: string } | null = null;
let lastClaudeObserverURL = "";

/**
 * Registers a Claude request snapshot so the observer can replay cache-warming
 * requests on a timer.
 * 옵저버가 타이머로 캐시 워밍 요청을 재생할 수 있도록 Claude 요청
 * 스냅샷을 등록한다.
 *
 * @param arg - URL, body, and headers of the observed request. 관찰된 요청의 URL, 본문, 헤더.
 */
export function registerClaudeObserver(arg: {
  url: string;
  body: unknown;
  headers: { [key: string]: string } | null;
}) {
  lastClaudeRequestTimes = 0;
  lastClaudeObserverLoad = Date.now();
  const clonedBody = safeStructuredClone(arg.body);
  const parsed = claudeObserverPayloadSchema.safeParse(clonedBody);
  const payload = parsed.success ? parsed.data : null;
  lastClaudeObserverPayload = payload;
  lastClaudeObserverHeaders = arg.headers;
  lastClaudeObserverURL = arg.url;
  if (payload) payload.max_tokens = 10;
  claudeObserver();
}

function stopClaudeObserver() {
  if (claudeObserverTimer !== null) {
    clearInterval(claudeObserverTimer);
    claudeObserverTimer = null;
  }
  claudeObserverRunning = false;
  lastClaudeObserverPayload = null;
  lastClaudeObserverHeaders = null;
  lastClaudeObserverURL = "";
}

function claudeObserver() {
  if (claudeObserverRunning) return;

  claudeObserverRunning = true;

  const fetchIt = async (tries = 0) => {
    const res = await globalFetch(lastClaudeObserverURL, {
      body: lastClaudeObserverPayload,
      headers: lastClaudeObserverHeaders ?? undefined,
      method: "POST",
    });
    if (res.status >= 400) if (tries < 3) void fetchIt(tries + 1);
  };

  const func = () => {
    //request every 4 minutes and 30 seconds
    if (lastClaudeObserverLoad > Date.now() - 1000 * 60 * 4.5) return;

    if (lastClaudeRequestTimes > 4) {
      stopClaudeObserver();
      return;
    }
    void fetchIt();
    lastClaudeObserverLoad = Date.now();
    lastClaudeRequestTimes += 1;
  };

  claudeObserverTimer = setInterval(func, 20000);
}