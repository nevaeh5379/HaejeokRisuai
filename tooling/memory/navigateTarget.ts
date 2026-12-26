import type { Locator, Page } from "@playwright/test";

export interface TargetNavigationOptions {
  bot: string | undefined;
  chat: string | undefined;
  timeoutMs: number;
}

export interface TargetNavigationResult {
  botOpened: string | null;
  chatOpened: string | null;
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
 * Finds the best matching locator from a list by exact trimmed text first,
 * falling back to a case-insensitive substring match.
 *
 * 로케이터 목록에서 공백을 제거한 정확 일치 항목을 우선 찾고, 없으면 대소문자 무시
 * 부분 일치 항목을 반환함.
 *
 * @param locator - Candidate element locator. 후보 요소 로케이터.
 * @param query - Desired display name. 찾고자 하는 표시 이름.
 * @returns Matching element locator and resolved text, or null. 일치하는 로케이터와 텍스트(없으면 null).
 */
async function findByDisplayName(
  locator: Locator,
  query: string,
): Promise<{ item: Locator; label: string } | null> {
  const count = await locator.count();
  const normalizedQuery = query.trim().toLowerCase();
  let partialMatch: { item: Locator; label: string } | null = null;

  for (let i = 0; i < count; i += 1) {
    const item = locator.nth(i);
    const rawText = (await item.innerText().catch(() => "")).trim();
    const label = rawText.split("\n")[0]?.trim() ?? rawText;
    const normalizedLabel = label.toLowerCase();
    if (normalizedLabel === normalizedQuery) {
      return { item, label };
    }
    if (!partialMatch && normalizedLabel.includes(normalizedQuery)) {
      partialMatch = { item, label };
    }
  }

  return partialMatch;
}

/**
 * Installs a Playwright locator handler that dismisses blocking alert or
 * plugin-permission overlays whenever they appear during target navigation.
 *
 * 봇·채팅 이동 중 알림이나 플러그인 권한 확인 모달이 나타나면 자동으로 닫아
 * 클릭을 이어갈 수 있게 하는 Playwright 로케이터 핸들러를 등록함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 */
async function registerAlertDismissHandler(page: Page): Promise<void> {
  const overlay = page.locator(".fixed.inset-0.z-\\[1000\\]");
  await page.addLocatorHandler(
    overlay,
    async () => {
      for (const name of ["NO", "OK", "Cancel", "Close"]) {
        const btn = overlay.getByRole("button", { name, exact: true }).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ force: true }).catch(() => undefined);
          return;
        }
      }
    },
    { noWaitAfter: true },
  );
}

/**
 * Searches for and opens a character card on the main menu by name.
 *
 * 메인 메뉴에서 봇 이름으로 캐릭터 카드를 검색해 클릭하고 채팅 화면 진입을 대기함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @param botName - Target character name. 진입할 봇 이름.
 * @param timeoutMs - Maximum wait timeout in ms. 최대 대기 시간(ms).
 * @returns Matched character label. 실제로 연 봇 이름.
 */
async function openBotByName(
  page: Page,
  botName: string,
  timeoutMs: number,
): Promise<string> {
  const searchInput = page
    .locator('input[placeholder="Search characters..."]')
    .first();
  await searchInput.waitFor({ state: "visible", timeout: 5000 }).catch(() => undefined);
  if (await searchInput.isVisible().catch(() => false)) {
    await searchInput.fill(botName);
    await sleep(450);
  }

  const cardButtons = page.locator("button[data-lazy-character-id]");
  const match = await findByDisplayName(cardButtons, botName);
  if (!match) {
    throw new Error(`Could not find bot matching "${botName}" on the main menu.`);
  }

  const charId = await match.item.getAttribute("data-lazy-character-id");
  const targetCard = charId
    ? page.locator(`button[data-lazy-character-id="${charId}"]`).first()
    : match.item;
  await targetCard.scrollIntoViewIfNeeded().catch(() => undefined);
  await targetCard.click({ force: true });

  await page
    .getByTestId("chat-input")
    .first()
    .waitFor({ state: "visible", timeout: timeoutMs });

  return match.label;
}

/**
 * Selects a chat entry from the sidebar chat list by name.
 *
 * 사이드바 채팅 목록에서 지정된 이름의 채팅을 찾아 선택함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @param chatName - Target chat name. 진입할 채팅 이름.
 * @param timeoutMs - Maximum wait timeout in ms. 최대 대기 시간(ms).
 * @returns Matched chat label. 실제로 선택한 채팅 이름.
 */
async function openChatByName(
  page: Page,
  chatName: string,
  timeoutMs: number,
): Promise<string> {
  const chatItems = page.locator("button.rs-sidechat-item");
  await chatItems.first().waitFor({ state: "visible", timeout: timeoutMs });

  const match = await findByDisplayName(chatItems, chatName);
  if (!match) {
    throw new Error(`Could not find chat matching "${chatName}" in the sidebar.`);
  }

  await match.item.scrollIntoViewIfNeeded().catch(() => undefined);
  await match.item.click({ force: true });
  await sleep(500);

  return match.label;
}

/**
 * Navigates to an optional target bot and chat after the app shell is ready.
 *
 * 앱 셸이 준비된 뒤 선택적으로 지정된 봇과 채팅방으로 이동함.
 *
 * @param page - Playwright page instance. Playwright 페이지 인스턴스.
 * @param options - Bot and chat selection options. 봇 및 채팅 선택 옵션.
 * @returns Names of the opened bot and chat, if any. 진입한 봇 및 채팅 이름.
 */
export async function navigateToTargetBotAndChat(
  page: Page,
  options: TargetNavigationOptions,
): Promise<TargetNavigationResult> {
  if (options.chat && !options.bot) {
    throw new Error("--chat requires --bot to be specified.");
  }

  if (!options.bot) {
    return { botOpened: null, chatOpened: null };
  }

  await registerAlertDismissHandler(page);
  const botOpened = await openBotByName(page, options.bot, options.timeoutMs);
  const chatOpened = options.chat
    ? await openChatByName(page, options.chat, options.timeoutMs)
    : null;

  return { botOpened, chatOpened };
}
