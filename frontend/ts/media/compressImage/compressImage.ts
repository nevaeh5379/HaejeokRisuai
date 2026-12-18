import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { getImageType } from "../imageType";
import { doLossyCompression } from "./lossyCompression";

export async function compressImage(data: Uint8Array) {
  const sql = await getSqlStorage();
  if (!(await sql.setting.get("imageCompression"))) return data;

  const type = getImageType(data);
  if (type !== "Unknown" && type !== "WEBP" && type !== "AVIF") {
    return await doLossyCompression(data);
  }

  return data;
}
