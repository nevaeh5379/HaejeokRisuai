import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";

export function updateAnimationSpeed() {
  const db = appSettings;
  document.documentElement.style.setProperty(
    "--risu-animation-speed",
    db.animationSpeed + "s",
  );
}
