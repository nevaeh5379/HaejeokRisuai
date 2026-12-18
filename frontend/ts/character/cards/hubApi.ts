import { language } from "src/lang";
import { alertNormal } from "../../alert";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { isRealmCreatorBlocked } from "../../realmBlocking";
import { hubURL } from "../../hub";
import type { hubType } from "../../hubCatalog";

export async function fetchRealmInfo(realmPath: string): Promise<hubType> {
  const res = await fetch(`${hubURL}/hub/info/${realmPath}`);
  if (res.status !== 200) throw new Error(await res.text());

  return await res.json();
}

export async function canAccessRealmCreator(
  creator?: string,
): Promise<boolean> {
  const sql = await getSqlStorage();
  const blockedCreators =
    (await sql.setting.get("blockedRealmCreators")) ?? [];
  if (isRealmCreatorBlocked(blockedCreators, creator)) {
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
