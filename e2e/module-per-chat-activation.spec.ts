import type { Page } from "@playwright/test";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import { expect, test } from "./fixtures";

/**
 * Regression spec for per-chat module activation:
 *   "전역 활성화는 되는데 채팅별 모듈 활성화가 안 된다."
 *
 * Root cause: the lazy-hydration refactor kept `moduleState.list` as a mix of
 * summary entries and fully loaded entries. Modules referenced only by the
 * active chat (or character/preset) stayed summary-only, so generation
 * consumers such as `getModuleTriggers` skipped them via
 * `if (!module?.trigger) continue`.
 *
 * The active-list redesign (`syncActiveModules`) loads every module of the
 * current context with full fields and evicts modules that are no longer
 * active. This spec asserts, against the real SQL storage:
 *
 * 1. A chat-scoped module is fully loaded (trigger present) when its chat is
 *    open, without being globally enabled.
 * 2. Switching chats loads the new chat's module and evicts the previous one.
 * 3. A cold start re-loads the chat-scoped module from storage.
 */

// Fallback URLs for raw browser dynamic imports. Vite's `src` alias only
// rewrites imports inside transformed modules, so specs must request real
// root-relative paths under `/frontend`.
// 원시 브라우저 동적 import의 폴백 URL. Vite의 `src` 별칭은 변환된 모듈
// 내부의 import만 재작성하므로, 스펙은 `/frontend` 경로의 실제 경로로
// 요청해야 한다.
const MODULE_STORAGE_FALLBACK =
  "/frontend/ts/storage/sql/moduleStorage.svelte.ts";
const ACTIVE_CHARACTER_FALLBACK =
  "/frontend/ts/storage/sql/activeCharacter.svelte.ts";
const MODULES_PROCESS_FALLBACK = "/frontend/ts/process/modules.ts";
const CHARACTER_DEFAULTS_FALLBACK = "/frontend/ts/character/defaults.ts";
const LEGACY_BRIDGE_FALLBACK = "/frontend/ts/plugins/legacyStorageBridge.ts";

const ALPHA_TRIGGER = "e2e-perchat-alpha-trigger";
const BETA_TRIGGER = "e2e-perchat-beta-trigger";
const NAMESPACE_TRIGGER = "e2e-perchat-namespace-trigger";
const CHARACTER_NAME = "Per Chat Activation E2E Character";

/** Structural view of the module store used by browser-side assertions. */
type ModuleStateView = {
  loaded: boolean;
  list: { id: string; trigger?: unknown }[];
};

/** Structural view of the generation-facing module helpers. */
type ModulesProcessView = {
  getModules: () => { id: string }[];
  getModuleTriggers: () => { comment?: string }[];
};

/** Module views observed atomically inside one browser evaluate. */
type ModuleViews = {
  activeModuleIds: string[];
  triggerComments: string[];
  listIds: string[];
  triggerLoadedIds: string[];
};

/**
 * Resolves the live browser URL of an app source module via resource timing
 * entries, falling back to the raw `/frontend` path when the module has not
 * been fetched yet. Vite appends `?t=` HMR-busting queries after source
 * edits; importing the raw URL without the query would land on a *second*
 * module instance with its own state.
 *
 * resource timing 엔트리로 앱 소스 모듈의 실제 브라우저 URL을 해석하며,
 * 아직 조회되지 않았다면 원시 `/frontend` 경로로 폴백한다. Vite는 소스
 * 편집 후 `?t=` HMR 무효화 쿼리를 붙이므로, 쿼리 없는 원시 URL을
 * import하면 상태가 별개인 *두 번째* 모듈 인스턴스에 도달한다.
 */
async function resolveAppUrl(
  page: Page,
  needle: string,
  fallback: string,
): Promise<string> {
  return page.evaluate(
    ({ needle: searchNeedle, fallback: searchFallback }) => {
      const perf = globalThis as unknown as {
        performance?: {
          getEntriesByType(type: string): { name: string }[];
        };
      };
      const entries = perf.performance?.getEntriesByType("resource") ?? [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = entries[i]?.name ?? "";
        if (name.includes(searchNeedle)) return name;
      }
      return searchFallback;
    },
    { needle, fallback },
  );
}

async function boot(page: Page) {
  await page.goto("/");
  await expect(page.locator("#preloading")).toHaveCount(0, {
    timeout: 120_000,
  });

  const skip = page.getByText(/Skip & Explore|직접 설정할래요/i).first();
  if (
    await skip
      .waitFor({ state: "visible", timeout: 30_000 })
      .then(() => true)
      .catch(() => false)
  ) {
    await skip.click();
  }

  await expect(page.getByText("Welcome to Haejeok RisuAI")).toHaveCount(0, {
    timeout: 30_000,
  });
}

/**
 * Runs a one-shot `page.evaluate` tolerant of Vite dev-server full reloads:
 * discovering a new dependency mid-test restarts the page and in-flight
 * dynamic imports fail with "Failed to fetch". The app state lives in SQL
 * storage, so retrying after the reload settles is safe.
 *
 * Vite dev 서버의 전체 새로고침에 견디는 일회성 `page.evaluate` 실행:
 * 테스트 중에 새 의존성이 발견되면 페이지가 재시작되고 진행 중이던 동적
 * import가 "Failed to fetch"로 실패한다. 앱 상태는 SQL 저장소에 있으므로
 * 새로고침이 안정화된 뒤 재시도하는 것이 안전하다.
 */
async function evaluateStable<A, T>(
  page: Page,
  fn: (arg: A) => Promise<T>,
  arg: A,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      // Playwright's PageFunction maps the argument through an `Unboxed`
      // wrapper that TypeScript cannot prove equal to a generic `A`; the
      // runtime payload is plain serializable data, so the cast is safe.
      // Playwright의 PageFunction은 인자를 `Unboxed` 래퍼로 매핑하는데,
      // TypeScript는 이를 제네릭 `A`와 동일하다고 증명할 수 없다. 런타임
      // 페이로드는 단순한 직렬화 가능 데이터이므로 캐스트는 안전하다.
      return await page.evaluate<T>(fn as never, arg);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const transient = message.includes(
        "Failed to fetch dynamically imported module",
      );
      if (!transient || attempt >= 4) throw error;
      await page.waitForTimeout(2000);
      await expect(page.locator("#preloading")).toHaveCount(0, {
        timeout: 120_000,
      });
    }
  }
}

/**
 * Waits until the module store has hydrated from SQL storage.
 * 모듈 저장소가 SQL 저장소에서 하이드레이션될 때까지 대기합니다.
 */
async function waitForModuleStore(page: Page) {
  const url = await resolveAppUrl(
    page,
    "storage/sql/moduleStorage.svelte",
    MODULE_STORAGE_FALLBACK,
  );
  await page.waitForFunction(
    async (targetUrl: string) => {
      try {
        const { moduleState } = (await import(
          /* @vite-ignore */ targetUrl
        )) as { moduleState: ModuleStateView };
        return moduleState.loaded === true;
      } catch {
        return false;
      }
    },
    url,
    { timeout: 60_000 },
  );
}

/**
 * Atomically polls the app's live module state until every expectation holds
 * inside ONE browser evaluate: the active list content, the generation views
 * (`getModules`, `getModuleTriggers`), and full trigger loading for each
 * expected module. A single evaluate per poll prevents split reads across
 * evaluates from observing inconsistent intermediate states.
 *
 * 앱의 실제 모듈 상태를 원자적으로 폴링하여 모든 기대값이 하나의 브라우저
 * evaluate 안에서 성립할 때까지 대기한다: 활성 목록 내용, 생성 뷰
 * (`getModules`, `getModuleTriggers`), 그리고 각 기대 모듈의 전체 트리거
 * 로드까지. 폴마다 단일 evaluate를 사용해 evaluate 간 분산 읽기가
 * 불일치하는 중간 상태를 관측하지 못하게 한다.
 */
async function waitForModuleViews(
  page: Page,
  expected: { activeIds: string[]; triggerComment: string },
): Promise<ModuleViews> {
  try {
    const handle = await page.waitForFunction(
      async ({
        moduleStorageFallback,
        modulesProcessFallback,
        activeIds,
        triggerComment,
      }: {
        moduleStorageFallback: string;
        modulesProcessFallback: string;
        activeIds: string[];
        triggerComment: string;
      }) => {
        const perf = globalThis as unknown as {
          performance?: {
            getEntriesByType(type: string): { name: string }[];
          };
        };
        const entries = perf.performance?.getEntriesByType("resource") ?? [];
        const resolve = (needle: string, fallback: string): string => {
          for (let i = entries.length - 1; i >= 0; i--) {
            const name = entries[i]?.name ?? "";
            if (name.includes(needle)) return name;
          }
          return fallback;
        };
        const sameIds = (a: string[], b: string[]): boolean => {
          const sortedA = [...a].sort();
          const sortedB = [...b].sort();
          return (
            sortedA.length === sortedB.length &&
            sortedA.every((id, index) => id === sortedB[index])
          );
        };
        try {
          const { moduleState } = (await import(
            /* @vite-ignore */ resolve(
              "storage/sql/moduleStorage.svelte",
              moduleStorageFallback,
            )
          )) as { moduleState: ModuleStateView };
          const { getModules, getModuleTriggers } = (await import(
            /* @vite-ignore */ resolve(
              "process/modules.ts",
              modulesProcessFallback,
            )
          )) as ModulesProcessView;
          if (!moduleState.loaded) return null;
          const listIds = moduleState.list.map((m) => m.id);
          const activeModuleIds = getModules().map((m) => m.id);
          const triggerComments = getModuleTriggers().map(
            (t) => t.comment ?? "",
          );
          const triggerLoadedIds = moduleState.list
            .filter((m) => Boolean(m.trigger))
            .map((m) => m.id);
          if (!sameIds(listIds, activeIds)) return null;
          if (!sameIds(activeModuleIds, activeIds)) return null;
          if (!triggerComments.includes(triggerComment)) return null;
          if (!activeIds.every((id) => triggerLoadedIds.includes(id))) {
            return null;
          }
          return {
            activeModuleIds,
            triggerComments,
            listIds,
            triggerLoadedIds,
          };
        } catch {
          return null;
        }
      },
      {
        moduleStorageFallback: MODULE_STORAGE_FALLBACK,
        modulesProcessFallback: MODULES_PROCESS_FALLBACK,
        activeIds: expected.activeIds,
        triggerComment: expected.triggerComment,
      },
      { timeout: 30_000 },
    );
    const views = (await handle.jsonValue()) as ModuleViews | null;
    if (!views) {
      throw new Error("waitForModuleViews resolved without a snapshot");
    }
    return views;
  } catch (error) {
    // Diagnostics: dump the live state once more before rethrowing so a
    // timeout reveals which condition diverged.
    // 진단: 다시 던지기 전에 실제 상태를 한 번 더 덤프하여, 시간 초과 시
    // 어느 조건이 어긋났는지 드러나게 한다.
    const snapshot = await page
      .evaluate(async ({ storageFallback, processFallback }) => {
        const perf = globalThis as unknown as {
          performance?: {
            getEntriesByType(type: string): { name: string }[];
          };
        };
        const entries = perf.performance?.getEntriesByType("resource") ?? [];
        const resolve = (needle: string, fallback: string): string => {
          for (let i = entries.length - 1; i >= 0; i--) {
            const name = entries[i]?.name ?? "";
            if (name.includes(needle)) return name;
          }
          return fallback;
        };
        try {
          const { moduleState } = (await import(
            /* @vite-ignore */ resolve(
              "storage/sql/moduleStorage.svelte",
              storageFallback,
            )
          )) as { moduleState: ModuleStateView };
          const { getModules, getModuleTriggers } = (await import(
            /* @vite-ignore */ resolve(
              "process/modules.ts",
              processFallback,
            )
          )) as ModulesProcessView;
          return {
            loaded: moduleState.loaded,
            listIds: moduleState.list.map((m) => m.id),
            triggerLoadedIds: moduleState.list
              .filter((m) => Boolean(m.trigger))
              .map((m) => m.id),
            activeModuleIds: getModules().map((m) => m.id),
            triggerComments: getModuleTriggers().map((t) => t.comment ?? ""),
          };
        } catch (importError) {
          return { importError: String(importError) };
        }
      }, {
        storageFallback: MODULE_STORAGE_FALLBACK,
        processFallback: MODULES_PROCESS_FALLBACK,
      })
      .catch((snapshotError) => ({ snapshotError: String(snapshotError) }));
    console.log("MODULE VIEWS SNAPSHOT:", JSON.stringify(snapshot));
    throw error;
  }
}

/** Seed result: stored identifiers that the assertions must use. */
type SeedResult = {
  chaId: string;
  alphaId: string;
  betaId: string;
};

test.describe("per-chat module activation", () => {
  test.setTimeout(240_000);

  test("loads chat modules with full details, evicts on switch, survives cold start", async ({
    page,
  }) => {
    await boot(page);
    await waitForModuleStore(page);

    // Seed: two modules, one character with two chats, chat 1 scoped to the
    // alpha module. Idempotent so an evaluate retry after a Vite reload
    // cannot duplicate fixtures.
    const seed = await evaluateStable<
      {
        moduleStorageUrl: string;
        characterDefaultsUrl: string;
        legacyBridgeUrl: string;
        activeCharacterUrl: string;
        alphaTriggerComment: string;
        betaTriggerComment: string;
        name: string;
      },
      SeedResult
    >(
      page,
      async ({
        moduleStorageUrl,
        characterDefaultsUrl,
        legacyBridgeUrl,
        activeCharacterUrl,
        alphaTriggerComment,
        betaTriggerComment,
        name,
      }) => {
        const { installModule, moduleState } = (await import(
          /* @vite-ignore */ moduleStorageUrl
        )) as {
          installModule: (module: RisuModule) => Promise<void>;
          moduleState: { catalog: { id: string; name: string }[] };
        };
        const triggerOf = (comment: string) =>
          JSON.stringify({
            comment,
            type: "manual",
            conditions: [],
            effect: [],
          });
        // `installModule` lets the storage layer mint the module ID, so the
        // seed must read the stored ID back (from the catalog on retries, or
        // from the mutated object after a fresh install) instead of assuming
        // the requested ID survives.
        // `installModule`는 저장소 계층이 모듈 ID를 생성하므로, 시드는
        // 요청한 ID가 보존된다고 가정하지 말고 (재시도 시 카탈로그에서,
        // 새로 설치 시 변경된 객체에서) 저장된 ID를 읽어야 한다.
        const installOnce = async (
          moduleName: string,
          description: string,
          triggerComment: string,
        ): Promise<string> => {
          const existing = moduleState.catalog.find(
            (m) => m.name === moduleName,
          );
          if (existing) return existing.id;
          const module = {
            id: `seed-${moduleName}`,
            name: moduleName,
            description,
            trigger: [triggerOf(triggerComment)],
          } as unknown as RisuModule;
          await installModule(module);
          return module.id;
        };
        const realAlphaId = await installOnce(
          "Per Chat Alpha",
          "Scoped to chat 1",
          alphaTriggerComment,
        );
        const realBetaId = await installOnce(
          "Per Chat Beta",
          "Scoped to chat 2",
          betaTriggerComment,
        );

        const {
          characterListState,
          selectCharacterById,
          updateActiveChat,
          activeCharacterState,
        } = (await import(
          /* @vite-ignore */ activeCharacterUrl
        )) as {
          characterListState: { items: { chaId: string; name: string }[] };
          selectCharacterById: (
            id: string,
            options?: { chatIndex?: number },
          ) => Promise<void>;
          updateActiveChat: (patch: { modules: string[] }) => Promise<void>;
          activeCharacterState: { chats: { id: string }[] };
        };

        let targetChaId =
          characterListState.items.find((c) => c.name === name)?.chaId ?? null;
        if (!targetChaId) {
          const { createBlankChar } = (await import(
            /* @vite-ignore */ characterDefaultsUrl
          )) as { createBlankChar: () => Record<string, unknown> };
          const { createCharacterFromLegacy } = (await import(
            /* @vite-ignore */ legacyBridgeUrl
          )) as {
            createCharacterFromLegacy: (
              value: Record<string, unknown>,
            ) => Promise<string>;
          };
          const character = createBlankChar();
          character.name = name;
          character.chats = [
            { message: [], note: "", name: "Chat 1", localLore: [] },
            { message: [], note: "", name: "Chat 2", localLore: [] },
          ];
          targetChaId = await createCharacterFromLegacy(character);
        }

        await selectCharacterById(targetChaId, { chatIndex: 0 });
        if (activeCharacterState.chats.length < 2) {
          throw new Error("seed character must expose two chats");
        }
        await updateActiveChat({ modules: [realAlphaId] });
        return {
          chaId: targetChaId,
          alphaId: realAlphaId,
          betaId: realBetaId,
        };
      },
      {
        moduleStorageUrl: await resolveAppUrl(
          page,
          "storage/sql/moduleStorage.svelte",
          MODULE_STORAGE_FALLBACK,
        ),
        characterDefaultsUrl: await resolveAppUrl(
          page,
          "character/defaults.ts",
          CHARACTER_DEFAULTS_FALLBACK,
        ),
        legacyBridgeUrl: await resolveAppUrl(
          page,
          "plugins/legacyStorageBridge.ts",
          LEGACY_BRIDGE_FALLBACK,
        ),
        activeCharacterUrl: await resolveAppUrl(
          page,
          "storage/sql/activeCharacter.svelte",
          ACTIVE_CHARACTER_FALLBACK,
        ),
        alphaTriggerComment: ALPHA_TRIGGER,
        betaTriggerComment: BETA_TRIGGER,
        name: CHARACTER_NAME,
      },
    );
    expect(seed.chaId).toBeTruthy();
    expect(seed.alphaId).toBeTruthy();
    expect(seed.betaId).toBeTruthy();

    // 1. Chat 1 open: alpha must be fully loaded even though it is not
    //    globally enabled. This is the exact regression (summary-only module
    //    skipped by getModuleTriggers), and beta must stay out of memory.
    const chat1Views = await waitForModuleViews(page, {
      activeIds: [seed.alphaId],
      triggerComment: ALPHA_TRIGGER,
    });
    expect(chat1Views.activeModuleIds).toEqual([seed.alphaId]);
    expect(chat1Views.triggerComments).toContain(ALPHA_TRIGGER);
    expect(chat1Views.triggerLoadedIds).toContain(seed.alphaId);
    expect(chat1Views.listIds).not.toContain(seed.betaId);

    // 2. Switch to chat 2 scoped to beta: beta loads fully, alpha is evicted.
    await evaluateStable(
      page,
      async ({
        activeCharacterUrl,
        beta,
      }: {
        activeCharacterUrl: string;
        beta: string;
      }) => {
        const { selectChatByIndex, updateActiveChat } = (await import(
          /* @vite-ignore */ activeCharacterUrl
        )) as {
          selectChatByIndex: (index: number) => Promise<void>;
          updateActiveChat: (patch: { modules: string[] }) => Promise<void>;
        };
        await selectChatByIndex(1);
        await updateActiveChat({ modules: [beta] });
      },
      {
        activeCharacterUrl: await resolveAppUrl(
          page,
          "storage/sql/activeCharacter.svelte",
          ACTIVE_CHARACTER_FALLBACK,
        ),
        beta: seed.betaId,
      },
    );
    const chat2Views = await waitForModuleViews(page, {
      activeIds: [seed.betaId],
      triggerComment: BETA_TRIGGER,
    });
    expect(chat2Views.activeModuleIds).toEqual([seed.betaId]);
    expect(chat2Views.triggerComments).toContain(BETA_TRIGGER);
    expect(chat2Views.triggerLoadedIds).toContain(seed.betaId);
    expect(chat2Views.listIds).not.toContain(seed.alphaId);

    // 3. Cold start: reloading the app must re-load the chat-scoped module
    //    from storage when its chat becomes active again.
    await page.goto("/");
    await expect(page.locator("#preloading")).toHaveCount(0, {
      timeout: 120_000,
    });
    await waitForModuleStore(page);
    await evaluateStable(
      page,
      async ({
        activeCharacterUrl,
        targetChaId,
      }: {
        activeCharacterUrl: string;
        targetChaId: string;
      }) => {
        const { selectCharacterById } = (await import(
          /* @vite-ignore */ activeCharacterUrl
        )) as {
          selectCharacterById: (
            id: string,
            options?: { chatIndex?: number },
          ) => Promise<void>;
        };
        await selectCharacterById(targetChaId, { chatIndex: 0 });
      },
      {
        activeCharacterUrl: await resolveAppUrl(
          page,
          "storage/sql/activeCharacter.svelte",
          ACTIVE_CHARACTER_FALLBACK,
        ),
        targetChaId: seed.chaId,
      },
    );
    const coldViews = await waitForModuleViews(page, {
      activeIds: [seed.alphaId],
      triggerComment: ALPHA_TRIGGER,
    });
    expect(coldViews.activeModuleIds).toEqual([seed.alphaId]);
    expect(coldViews.triggerComments).toContain(ALPHA_TRIGGER);
    expect(coldViews.triggerLoadedIds).toContain(seed.alphaId);
  });

  test("resolves preset integration namespace references", async ({
    page,
  }) => {
    await boot(page);
    await waitForModuleStore(page);

    // Install a namespaced module and reference it through the preset's
    // moduleIntergration (a namespace, not an ID). The active-list sync must
    // resolve the namespace through the module index and load full fields.
    // 네임스페이스된 모듈을 설치하고 프리셋의 moduleIntergration(ID가 아닌
    // 네임스페이스)으로 참조한다. 활성 목록 동기화는 모듈 인덱스로
    // 네임스페이스를 해석하고 전체 필드를 로드해야 한다.
    const namespace = "e2e-perchat-namespace-beta";
    const betaId = await evaluateStable(
      page,
      async ({
        moduleStorageUrl,
        presetStorageUrl,
        triggerComment,
        targetNamespace,
      }: {
        moduleStorageUrl: string;
        presetStorageUrl: string;
        triggerComment: string;
        targetNamespace: string;
      }) => {
        const { installModule } = (await import(
          /* @vite-ignore */ moduleStorageUrl
        )) as { installModule: (module: RisuModule) => Promise<void> };
        const module = {
          id: `seed-${targetNamespace}`,
          name: "Per Chat Namespace Beta",
          description: "Scoped by preset namespace",
          namespace: targetNamespace,
          trigger: [
            JSON.stringify({
              comment: triggerComment,
              type: "manual",
              conditions: [],
              effect: [],
            }),
          ],
        } as unknown as RisuModule;
        await installModule(module);
        const { setActivePresetSetting } = (await import(
          /* @vite-ignore */ presetStorageUrl
        )) as {
          setActivePresetSetting: (key: string, value: string) => void;
        };
        setActivePresetSetting("moduleIntergration", targetNamespace);
        return module.id;
      },
      {
        moduleStorageUrl: await resolveAppUrl(
          page,
          "storage/sql/moduleStorage.svelte",
          MODULE_STORAGE_FALLBACK,
        ),
        presetStorageUrl: await resolveAppUrl(
          page,
          "storage/sql/presetStorage.svelte",
          "/frontend/ts/storage/sql/presetStorage.svelte.ts",
        ),
        triggerComment: NAMESPACE_TRIGGER,
        targetNamespace: namespace,
      },
    );
    expect(betaId).toBeTruthy();

    const views = await waitForModuleViews(page, {
      activeIds: [betaId],
      triggerComment: NAMESPACE_TRIGGER,
    });
    expect(views.activeModuleIds).toEqual([betaId]);
    expect(views.triggerLoadedIds).toContain(betaId);
  });
});