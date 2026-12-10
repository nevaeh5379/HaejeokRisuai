import { language } from "src/lang";
import { alertNormal } from "../../alert";
import { appSettings } from "../../storage/sql/settingsStorage.svelte";
import { isRealmCreatorBlocked } from "../../realmBlocking";
import { hubURL } from "../../hub";
import type { hubType } from "../../hubCatalog";

export async function fetchRealmInfo(realmPath: string): Promise<hubType> {
  const res = await fetch(`${hubURL}/hub/info/${realmPath}`);
  if (res.status !== 200) throw new Error(await res.text());

  return await res.json();
}

export function canAccessRealmCreator(creator?: string): boolean {
  if (
    isRealmCreatorBlocked(
      appSettings.blockedRealmCreators ?? [],
      creator,
    )
  ) {
    alertNormal(language.realmCreatorBlocked);
    return false;
  }

  return true;
}

export async function getHubResources(id: string) {
  const res = await fetch(`${hubURL}/resource/${id}`);
  if (res.status !== 200) throw await res.text();

  return Buffer.from(await res.arrayBuffer());
}
