import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { getModelInfo } from "../../model/modellist";

/** Display labels only; never substitute these into a provider request. */
export function getRequestModelLabel(id: string, registeredName?: string) {
  if (id.startsWith("xcustom:::") || id.startsWith("pluginmodel:::")) {
    const name = registeredName ?? getModelInfo(id).name;
    return name && name !== id ? name : id.split(":::")[1] || id;
  }
  if (id === "custom") {
    return activePreset.currentPluginProvider || id;
  }
  return getGenerationModelString(id);
}

export function getGenerationModelString(name?: string) {
  const db = appSettings;
  switch (name ?? activePreset.aiModel) {
    case "reverse_proxy":
      return (
        "custom-" +
        (db.reverseProxyOobaMode
          ? "ooba"
          : activePreset.customProxyRequestModel)
      );
    case "openrouter":
      return "openrouter-" + activePreset.openrouterRequestModel;
    case "nanogpt": {
      const modelLabel = db.nanogptRequestModelName || db.nanogptRequestModel;
      return (
        "NanoGPT " +
        modelLabel +
        (db.nanogptUseSubscriptionEndpoint ? " [SUB]" : "")
      );
    }
    case "ollama-hosted":
    case "ollama-cloud": {
      const modelLabel =
        name === "ollama-cloud"
          ? db.ollamaCloudModelName || db.ollamaCloudModel
          : db.ollamaModelName || db.ollamaModel;
      return `Ollama ${name === "ollama-cloud" ? "Cloud" : "Local"} ${modelLabel}`;
    }
    default:
      return name ?? activePreset.aiModel;
  }
}
