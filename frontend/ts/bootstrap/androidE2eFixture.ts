import { createBlankChar } from "../character/defaults";
import { updateColorScheme } from "../gui/colorscheme";
import { applyUITheme } from "../gui/uiTheme";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import { createCharacterFromLegacy } from "../plugins/legacyStorageBridge";
import { batchStorageNotifications } from "../storage/sql/storageEvents.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

const fixtureReadyKey = "risu_android_e2e_module_rendering_fixture_ready_v5";
const tosAcceptanceKey = "haejeok_tos_2026_08_23";
const moduleId = "android-e2e-module-actions";
const promptModuleId = "android-e2e-prompt-rendering";
const promptModuleNamespace = "android-e2e-prompt-rendering-namespace";
const fixtureCharacterName = "Android E2E Module Rendering Character";

const fixtureModule: RisuModule = {
  id: moduleId,
  name: "Android E2E Module Actions",
  description: "Exercises persisted Android chat modules",
  trigger: [
    JSON.stringify({
      comment: "Android E2E module action",
      type: "manual",
      conditions: [],
      effect: [
        {
          type: "triggerlua",
          code: `
            function onButtonClick(id, button)
              if button == "android-e2e-module-action" then
                addChat(id, "user", "android module button worked")
              end
            end
          `,
        },
      ],
    }),
  ] as unknown as RisuModule["trigger"],
};

const promptFixtureModule: RisuModule = {
  id: promptModuleId,
  namespace: promptModuleNamespace,
  name: "Android E2E Prompt Rendering",
  description: "Exercises prompt-selected module CBS, HTML, and CSS rendering",
  regex: [
    {
      comment: "Android E2E prompt module renderer",
      type: "editdisplay",
      in: "ANDROID_E2E_PROMPT_MODULE_MARKER",
      out: '<style>#android-e2e-prompt-render { color: rgb(1, 2, 3); }</style><span id="android-e2e-prompt-render">android prompt cbs: {{char}}</span>',
    },
  ],
};

export async function prepareAndroidE2eFixture(): Promise<"ready" | "reload"> {
  const sql = await getSqlStorage();

  localStorage.setItem(tosAcceptanceKey, "true");

  // Exercise the Android-specific appearance path in every packaged E2E run.
  // This intentionally goes through the same theme/color functions used by
  // Display Settings so Material You colors and immersive system bars are covered.
  await sql.setting.set("uiTheme", "android");
  applyUITheme("android");
  updateColorScheme();

  const characterCount = await sql.character.count();
  const characters =
    characterCount > 0
      ? await sql.character.list({ offset: 0, limit: characterCount })
      : [];
  const existingCharacter = characters.find(
    (character) => character.name === fixtureCharacterName,
  );
  const moduleTotal = await sql.module.count();
  const moduleCatalog =
    moduleTotal > 0
      ? await sql.module.list({ offset: 0, limit: moduleTotal })
      : [];
  // The active list only holds activated modules, so installation checks must
  // consult the full catalog instead.
  // 활성 목록에는 활성화된 모듈만 있으므로, 설치 여부는 전체 카탈로그로
  // 확인해야 합니다.
  const isInstalled = (id: string) =>
    moduleCatalog.some((module) => module.id === id);
  if (existingCharacter && isInstalled(moduleId) && isInstalled(promptModuleId)) {
    localStorage.setItem(fixtureReadyKey, "true");
    return "ready";
  }

  await sql.setting.set("didFirstSetup", true);

  if (!isInstalled(moduleId)) {
    await batchStorageNotifications(async () => {
      const created = await sql.module.create(fixtureModule.name || "Untitled Module");
      const { id: _ignoredId, ...patch } = fixtureModule;
      await created.update(patch);
      const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
      if (!currentOrder.includes(created.id)) {
        await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
      }
    });
  }

  if (!isInstalled(promptModuleId)) {
    await batchStorageNotifications(async () => {
      const created = await sql.module.create(
        promptFixtureModule.name || "Untitled Module",
      );
      const { id: _ignoredId, ...patch } = promptFixtureModule;
      await created.update(patch);
      const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
      if (!currentOrder.includes(created.id)) {
        await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
      }
    });
  }

  const currentEnabledModules =
    (await sql.setting.get("enabledModules")) ?? [];
  const enabledModules = currentEnabledModules.filter(
    (id) => id !== promptModuleId,
  );
  if (!enabledModules.includes(moduleId)) enabledModules.push(moduleId);

  if (
    enabledModules.length !== currentEnabledModules.length ||
    enabledModules.some((id, index) => id !== currentEnabledModules[index])
  ) {
    await sql.setting.set("enabledModules", [...new Set(enabledModules)]);
  }

  const activePreset = await sql.preset.active.get();
  const targetPresetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  if (targetPresetId) {
    await sql.preset.update(targetPresetId, {
      moduleIntergration: promptModuleNamespace,
    });
  }

  if (!existingCharacter) {
    const character = createBlankChar();
    character.name = fixtureCharacterName;
    character.globalLore = [];
    character.customscript = [];
    character.triggerscript = [];
    character.chats[0].modules = [];
    character.chats[0].message = [
      {
        role: "char",
        data: 'ANDROID_E2E_PROMPT_MODULE_MARKER\n\n<button class="button-default" risu-btn="android-e2e-module-action">Run Android module action</button>',
        chatId: "android-e2e-module-message",
      },
    ];
    // Persists the character together with its chat and messages in one pass.
    await createCharacterFromLegacy(character, sql);
  }

  localStorage.setItem(fixtureReadyKey, "true");
  return "ready";
}
