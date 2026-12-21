import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getModelInfo } from "../../model/modellist";

async function readActivePresetFields<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
  sql: ISqlStorage,
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const active = await sql.preset.active.get();
  if (active) {
    const fields = await active.get(...keys);
    return { ...fields, id: active.id };
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  const fields = await sql.preset.read(first[0].id, ...keys);
  return { ...fields, id: first[0].id };
}

/**
 * Resolves a display label for a model identifier from current preset/global settings.
 * 현재 프리셋·전역 설정에서 모델 식별자의 표시 레이블을 조회합니다.
 *
 * @param id - Internal or provider model identifier. 내부 또는 제공자 모델 식별자입니다.
 * @param registeredName - Optional already-known display name. 선택적으로 이미 알려진 표시 이름입니다.
 * @returns Display label; never substitute into a provider request. 표시 레이블이며 제공자 요청에는 대체하지 않습니다.
 */
export async function getRequestModelLabel(
  id: string,
  registeredName?: string,
): Promise<string> {
  if (id.startsWith("xcustom:::") || id.startsWith("pluginmodel:::")) {
    const name = registeredName ?? getModelInfo(id).name;
    return name && name !== id ? name : id.split(":::")[1] || id;
  }
  if (id === "custom") {
    const sql = await getSqlStorage();
    const preset = await readActivePresetFields(["currentPluginProvider"], sql);
    return preset?.currentPluginProvider || id;
  }
  return await getGenerationModelString(id);
}

interface GenerationModelSettings {
  reverseProxyOobaMode?: boolean;
  nanogptRequestModelName?: string;
  nanogptRequestModel?: string;
  nanogptUseSubscriptionEndpoint?: boolean;
  ollamaCloudModelName?: string;
  ollamaCloudModel?: string;
  ollamaModelName?: string;
  ollamaModel?: string;
}

function openrouterModelLabel(
  preset: (Pick<PresetFields, "openrouterRequestModel"> & { id: string }) | null,
): string {
  return "openrouter-" + (preset?.openrouterRequestModel ?? "");
}

function reverseProxyModelLabel(
  settings: GenerationModelSettings,
  customProxyRequestModel: string | undefined,
): string {
  return (
    "custom-" +
    (settings.reverseProxyOobaMode ? "ooba" : (customProxyRequestModel ?? ""))
  );
}

function nanogptModelLabel(settings: GenerationModelSettings): string {
  const modelLabel =
    settings.nanogptRequestModelName || settings.nanogptRequestModel || "";
  return (
    "NanoGPT " +
    modelLabel +
    (settings.nanogptUseSubscriptionEndpoint ? " [SUB]" : "")
  );
}

function ollamaModelLabel(
  settings: GenerationModelSettings,
  resolvedName: string,
): string {
  const isCloud = resolvedName === "ollama-cloud";
  const modelLabel = isCloud
    ? settings.ollamaCloudModelName || settings.ollamaCloudModel || ""
    : settings.ollamaModelName || settings.ollamaModel || "";
  return `Ollama ${isCloud ? "Cloud" : "Local"} ${modelLabel}`;
}

/**
 * Resolves the runtime generation model string from current preset/global settings.
 * 현재 프리셋·전역 설정에서 런타임 생성 모델 문자열을 결정합니다.
 *
 * @param name - Optional provider/model key overriding the active preset model. 활성 프리셋 모델을 덮어쓸 선택적 제공자·모델 키입니다.
 * @returns Normalized model string used by generation code. 생성 코드가 사용하는 정규화된 모델 문자열입니다.
 */
export async function getGenerationModelString(name?: string): Promise<string> {
  const sql = await getSqlStorage();
  const [preset, settings] = await Promise.all([
    readActivePresetFields(
      [
        "aiModel",
        "customProxyRequestModel",
        "openrouterRequestModel",
      ],
      sql,
    ),
    sql.setting.getMany([
      "reverseProxyOobaMode",
      "nanogptRequestModelName",
      "nanogptRequestModel",
      "nanogptUseSubscriptionEndpoint",
      "ollamaCloudModelName",
      "ollamaCloudModel",
      "ollamaModelName",
      "ollamaModel",
    ]),
  ]);
  const resolvedName = name ?? preset?.aiModel ?? "";
  switch (resolvedName) {
    case "reverse_proxy":
      return reverseProxyModelLabel(
        settings,
        preset?.customProxyRequestModel,
      );
    case "openrouter":
      return openrouterModelLabel(preset);
    case "nanogpt":
      return nanogptModelLabel(settings);
    case "ollama-hosted":
    case "ollama-cloud":
      return ollamaModelLabel(settings, resolvedName);
    default:
      return resolvedName;
  }
}
