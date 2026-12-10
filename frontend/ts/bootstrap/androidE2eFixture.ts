import { createBlankChar } from "../character/defaults";
import { updateColorScheme } from "../gui/colorscheme";
import { applyUITheme } from "../gui/uiTheme";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import { createCharacterFromLegacy } from "../plugins/legacyStorageBridge";
import {
  characterListState,
} from "src/ts/storage/sql/activeCharacter.svelte";
import {
  installModule,
  moduleState,
  setEnabledModules,
} from "../storage/sql/moduleStorage.svelte";
import { setActivePresetSetting } from "../storage/sql/presetStorage.svelte";
import { flushPendingSettingWrites, setSetting } from "src/ts/storage/sql/settingsStorage.svelte";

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
  if (!moduleState.loaded) {
    throw new Error(
      "Android E2E fixture cannot seed modules before ModuleStore hydration",
    );
  }

  localStorage.setItem(tosAcceptanceKey, "true");

  // Exercise the Android-specific appearance path in every packaged E2E run.
  // This intentionally goes through the same theme/color functions used by
  // Display Settings so Material You colors and immersive system bars are covered.
  setSetting("uiTheme", "android");
  applyUITheme("android");
  updateColorScheme();

  const existingCharacter = characterListState.items.find(
    (character) => character.name === fixtureCharacterName,
  );
  // The active list only holds activated modules, so installation checks must
  // consult the full catalog instead.
  // 활성 목록에는 활성화된 모듈만 있으므로, 설치 여부는 전체 카탈로그로
  // 확인해야 합니다.
  const isInstalled = (id: string) =>
    moduleState.catalog.some((module) => module.id === id);
  if (existingCharacter && isInstalled(moduleId) && isInstalled(promptModuleId)) {
    localStorage.setItem(fixtureReadyKey, "true");
    return "ready";
  }

  setSetting("didFirstSetup", true);

  if (!isInstalled(moduleId)) {
    await installModule(fixtureModule);
  }

  if (!isInstalled(promptModuleId)) {
    await installModule(promptFixtureModule);
  }

  const enabledModules = moduleState.enabledModules.filter(
    (id) => id !== promptModuleId,
  );
  if (!enabledModules.includes(moduleId)) enabledModules.push(moduleId);

  if (
    enabledModules.length !== moduleState.enabledModules.length ||
    enabledModules.some((id, index) => id !== moduleState.enabledModules[index])
  ) {
    await setEnabledModules(enabledModules);
  }

  setActivePresetSetting("moduleIntergration", promptModuleNamespace);

  if (!existingCharacter) {
    const character = createBlankChar();
    character.name = fixtureCharacterName;
    delete character.globalLore;
    delete character.customscript;
    delete character.triggerscript;
    character.chats[0].modules = [];
    character.chats[0].message = [
      {
        role: "char",
        data: 'ANDROID_E2E_PROMPT_MODULE_MARKER\n\n<button class="button-default" risu-btn="android-e2e-module-action">Run Android module action</button>',
        chatId: "android-e2e-module-message",
      },
    ];
    // Persists the character together with its chat and messages in one pass.
    await createCharacterFromLegacy(character);
  }

  await flushPendingSettingWrites();

  localStorage.setItem(fixtureReadyKey, "true");
  return "ready";
}
