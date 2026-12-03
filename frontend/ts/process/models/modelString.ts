import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";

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
