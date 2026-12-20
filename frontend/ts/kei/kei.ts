import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { hubURL } from "../realm/hub";

/**
 * Returns the configured Kei server URL, falling back to the hub URL.
 * 설정된 Kei 서버 URL을 반환하며, 설정이 없으면 허브 URL을 사용합니다.
 *
 * @returns The resolved Kei server URL. 결정된 Kei 서버 URL입니다.
 */
export async function keiServerURL(): Promise<string> {
  const sql = await getSqlStorage();
  const configured = await sql.setting.get("keiServerURL");
  if (configured) return configured;
  return hubURL + "/kei";
}
