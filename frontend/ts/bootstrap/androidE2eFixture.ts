import { createBlankChar } from "../characterDefaults";
import { updateColorScheme } from "../gui/colorscheme";
import { applyUITheme } from "../gui/uiTheme";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import { addCharacter, charactersState } from "src/ts/storage/sql/characterStorage.svelte";
import { persistNewChatMessages } from "../storage/sql/messagePersistence";
import {
  getModuleById,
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
const characterId = "android-e2e-module-rendering-character";
const chatId = "android-e2e-module-rendering-chat";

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

  const characterIndex = charactersState.list.findIndex(
    (character) => character.chaId === characterId,
  );
  if (
    characterIndex >= 0 &&
    getModuleById(moduleId) &&
    getModuleById(promptModuleId)
  ) {
    localStorage.setItem(fixtureReadyKey, "true");
    return "ready";
  }

  setSetting("didFirstSetup", true);

  if (!getModuleById(moduleId)) {
    await installModule(fixtureModule);
  }

  if (!getModuleById(promptModuleId)) {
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

  if (characterIndex < 0) {
    const character = createBlankChar();
    character.chaId = characterId;
    character.name = "Android E2E Module Rendering Character";
    delete character.globalLore;
    delete character.customscript;
    delete character.triggerscript;
    character.chats[0].id = chatId;
    character.chats[0].modules = [];
    character.chats[0].message = [
      {
        role: "char",
        data: 'ANDROID_E2E_PROMPT_MODULE_MARKER\n\n<button class="button-default" risu-btn="android-e2e-module-action">Run Android module action</button>',
        chatId: "android-e2e-module-message",
      },
    ];
    addCharacter(character);
    await persistNewChatMessages(
      characterId,
      chatId,
      character.chats[0].message,
    );
  }

  await flushPendingSettingWrites();

  localStorage.setItem(fixtureReadyKey, "true");
  return "ready";
}
