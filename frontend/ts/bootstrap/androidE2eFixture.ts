import { createBlankChar } from "../character/defaults";
import { updateColorScheme } from "../gui/colorscheme";
import { applyUITheme } from "../gui/uiTheme";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { ModuleUpdate } from "@risuai/protocol/domain/module.ts";
import type { triggerscript } from "@risuai/protocol/domain/database.ts";
import { createCharacterFromLegacy } from "../plugins/legacyStorageBridge";
import { batchStorageNotifications } from "../storage/sql/storageEvents.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

const fixtureReadyKey = "risu_android_e2e_module_rendering_fixture_ready_v5";
const tosAcceptanceKey = "haejeok_tos_2026_08_23";
const moduleId = "android-e2e-module-actions";
const promptModuleId = "android-e2e-prompt-rendering";
const promptModuleNamespace = "android-e2e-prompt-rendering-namespace";
const fixtureCharacterName = "Android E2E Module Rendering Character";

const fixtureTrigger: triggerscript[] = [
  {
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
  },
];

const fixtureModule: RisuModule = {
  id: moduleId,
  name: "Android E2E Module Actions",
  description: "Exercises persisted Android chat modules",
  trigger: fixtureTrigger,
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

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

/**
 * Creates a fixture module, applies its patch and appends it to the module
 * order when missing.
 * 픽스처 모듈을 생성하고 패치를 적용한 뒤 모듈 순서에 없으면 추가합니다.
 */
async function installFixtureModule(
  sql: SqlStorage,
  fixture: RisuModule,
  patch: ModuleUpdate,
): Promise<void> {
  await batchStorageNotifications(async () => {
    const created = await sql.module.create(fixture.name || "Untitled Module");
    await created.update(patch);
    const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
    if (!currentOrder.includes(created.id)) {
      await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
    }
  });
}

/**
 * Ensures the action module stays enabled while the prompt module stays
 * disabled for the E2E run.
 * E2E 실행 동안 액션 모듈은 활성 상태로 유지하고 프롬프트 모듈은 비활성
 * 상태로 유지합니다.
 */
async function ensureFixtureModulesEnabled(sql: SqlStorage): Promise<void> {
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
}

/**
 * Points the target preset at the prompt module namespace so prompt-selected
 * rendering is exercised.
 * 대상 프리셋을 프롬프트 모듈 네임스페이스로 지정하여 프롬프트 선택
 * 렌더링을 실행합니다.
 */
async function applyPromptNamespaceToPreset(sql: SqlStorage): Promise<void> {
  const activePreset = await sql.preset.active.get();
  const fallbackPresets = activePreset
    ? []
    : await sql.preset.list({ offset: 0, limit: 1 });
  const fallbackPreset = fallbackPresets.length > 0 ? fallbackPresets[0] : undefined;
  const targetPresetId = activePreset?.id ?? fallbackPreset?.id ?? null;
  if (targetPresetId) {
    await sql.preset.update(targetPresetId, {
      moduleIntergration: promptModuleNamespace,
    });
  }
}

/**
 * Creates the blank fixture character carrying the E2E prompt marker
 * message.
 * E2E 프롬프트 마커 메시지를 담은 빈 픽스처 캐릭터를 생성합니다.
 */
async function createFixtureCharacter(sql: SqlStorage): Promise<void> {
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

export async function prepareAndroidE2eFixture(): Promise<"ready" | "reload"> {
  const sql = await getSqlStorage();

  localStorage.setItem(tosAcceptanceKey, "true");

  // Exercise the Android-specific appearance path in every packaged E2E run.
  // This intentionally goes through the same theme/color functions used by
  // Display Settings so Material You colors and immersive system bars are covered.
  await sql.setting.set("uiTheme", "android");
  void applyUITheme("android");
  void updateColorScheme();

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
    moduleTotal > 0 ? await sql.module.list({ offset: 0, limit: moduleTotal }) : [];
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
    await installFixtureModule(sql, fixtureModule, {
      name: fixtureModule.name,
      description: fixtureModule.description,
      trigger: fixtureModule.trigger,
    });
  }

  if (!isInstalled(promptModuleId)) {
    await installFixtureModule(sql, promptFixtureModule, {
      namespace: promptFixtureModule.namespace,
      name: promptFixtureModule.name,
      description: promptFixtureModule.description,
      regex: promptFixtureModule.regex,
    });
  }

  await ensureFixtureModulesEnabled(sql);
  await applyPromptNamespaceToPreset(sql);

  if (!existingCharacter) {
    await createFixtureCharacter(sql);
  }

  localStorage.setItem(fixtureReadyKey, "true");
  return "ready";
}