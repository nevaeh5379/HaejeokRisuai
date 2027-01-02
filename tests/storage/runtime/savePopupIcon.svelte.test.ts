import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import SavePopupIcon from "src/lib/Others/SavePopupIcon.svelte";
import { appShellReady } from "src/ts/core/stores.svelte";
import {
  getSqlStorage,
  resetSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { openInMemorySqlStorage } from "../helpers/sqliteStorage.ts";

interface SavePopupHarness {
  target: HTMLDivElement;
  dispose: () => Promise<void>;
}

/**
 * Waits for Svelte effects and pending microtasks to settle.
 * Svelte 이펙트와 대기 중인 마이크로태스크가 정착할 때까지 대기함.
 */
async function flushPending(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    flushSync();
    await Promise.resolve();
  }
  flushSync();
}

/**
 * Reads the current `data-save-indicator` attribute rendered inside the mount target.
 * 마운트 대상 내부에 렌더링된 현재 `data-save-indicator` 속성을 읽음.
 *
 * @param target - Mounted DOM container. 마운트된 DOM 컨테이너.
 * @returns Indicator state string or null when hidden. 인디케이터 상태 문자열 또는 숨김 시 null.
 */
function readIndicator(target: HTMLElement): string | null {
  return (
    target
      .querySelector("[data-save-indicator]")
      ?.getAttribute("data-save-indicator") ?? null
  );
}

/**
 * Creates a real in-memory SQLite storage and mounts `SavePopupIcon`.
 * 실제 인메모리 SQLite 저장소를 생성하고 `SavePopupIcon`을 마운트함.
 *
 * @param options - Initial shell readiness and `showSavingIcon` setting. 초기 셸 준비 여부 및 `showSavingIcon` 설정.
 * @returns Active test harness for cleanup. 정리를 위한 활성 테스트 하네스.
 */
async function mountSavePopup(options: {
  appReady: boolean;
  showSavingIcon: boolean;
}): Promise<SavePopupHarness> {
  const handle = await openInMemorySqlStorage();
  await handle.storage.setting.setMany({
    showSavingIcon: options.showSavingIcon,
  });
  setSqlStorageForTesting(handle.storage);
  appShellReady.set(options.appReady);

  const target = document.createElement("div");
  document.body.appendChild(target);
  const component = mount(SavePopupIcon, { target });
  await flushPending();

  return {
    target,
    async dispose(): Promise<void> {
      await unmount(component);
      target.remove();
      appShellReady.set(false);
      resetSqlStorage();
      await handle.close();
    },
  };
}

/**
 * Verifies that failed SQL writes never show the saved badge and clear an active one.
 * 실패한 SQL 쓰기가 저장 완료 배지를 띄우지 않고 기존 배지도 즉시 지우는지 검증함.
 *
 * @param target - Mounted DOM container. 마운트된 DOM 컨테이너.
 */
async function verifyFailedSaveClearsIndicator(
  target: HTMLElement,
): Promise<void> {
  const sql = await getSqlStorage();
  await expect(
    sql.chat.create("missing-character-id", "Broken Chat"),
  ).rejects.toThrow();
  await flushPending();
  expect(readIndicator(target)).toBeNull();

  await sql.character.create("Saved First");
  await flushPending();
  expect(readIndicator(target)).toBe("saved");

  await expect(
    sql.chat.create("missing-character-id", "Broken Again"),
  ).rejects.toThrow();
  await flushPending();
  expect(readIndicator(target)).toBeNull();
}

describe("SavePopupIcon (real SQLite)", () => {
  let activeHarness: SavePopupHarness | null = null;

  afterEach(async () => {
    vi.useRealTimers();
    if (!activeHarness) return;
    const harness = activeHarness;
    activeHarness = null;
    await harness.dispose();
  });

  it("shows saved indicator on a fast SQL write and hides it after 2500ms", async () => {
    activeHarness = await mountSavePopup({
      appReady: true,
      showSavingIcon: true,
    });
    expect(readIndicator(activeHarness.target)).toBeNull();

    vi.useFakeTimers();
    const sql = await getSqlStorage();
    await sql.character.create("Fast Save");
    await flushPending();
    expect(readIndicator(activeHarness.target)).toBe("saved");

    vi.advanceTimersByTime(2500);
    flushSync();
    expect(readIndicator(activeHarness.target)).toBeNull();
  });

  it("suppresses and clears the saved indicator when a SQL write fails", async () => {
    activeHarness = await mountSavePopup({
      appReady: true,
      showSavingIcon: true,
    });
    await verifyFailedSaveClearsIndicator(activeHarness.target);
  });

  it("stays hidden while appShellReady is false or showSavingIcon is disabled", async () => {
    activeHarness = await mountSavePopup({
      appReady: false,
      showSavingIcon: true,
    });
    await (await getSqlStorage()).character.create("Before Ready");
    await flushPending();
    expect(readIndicator(activeHarness.target)).toBeNull();

    await activeHarness.dispose();
    activeHarness = await mountSavePopup({
      appReady: true,
      showSavingIcon: false,
    });
    await (await getSqlStorage()).character.create("Icon Disabled");
    await flushPending();
    expect(readIndicator(activeHarness.target)).toBeNull();
  });
});
