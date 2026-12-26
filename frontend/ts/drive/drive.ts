import {
  alertError,
  alertInput,
  alertNormal,
  alertSelect,
  alertStore,
  alertProgress,
} from "../gui/alert";
import { createDatabaseSnapshot } from "../storage/database/databaseSnapshot";

import { forageStorage, getUncleanables, openURL } from "../core/globalApi.svelte";
import { isTauri } from "src/ts/core/platform";
import {
  BaseDirectory,
  exists,
  readFile,
  readDir,
  writeFile,
} from "@tauri-apps/plugin-fs";
import * as m from "src/paraglide/messages";
import { relaunch } from "@tauri-apps/plugin-process";
import { sleep } from "../util/util";
import { hubURL } from "../realm/hub";
import {
  decodeRisuSave,
  encodeRisuSaveLegacyAsync,
} from "../storage/backup/risuSave";
import {
  collectColdStorageBackupPayloads,
  confirmIncompleteColdStorageOperation,
  getColdStorageBackupName,
  isColdStorageBackupData,
  listColdDataKeys,
  setColdStorageItem,
} from "../process/coldstorage/coldstorage.svelte";
import { z } from "zod";
import { legacyDatabaseSchema } from "../storage/database/legacyDatabaseSchema";
import {
  buildPortableLocalBackupDatabase,
  createBackupDatabaseSnapshot,
} from "./backup/local";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

type DriveFile = {
  mimeType: string;
  name: string;
  id: string;
};

type DriveAuthType = "save" | "load" | "loadtauri" | "savetauri" | "reftoken";

type DriveLoadMode = "backup" | "sync";

interface DriveDatabaseCandidate {
  file: DriveFile;
  timestamp: number;
}

interface DriveImageRestoreContext {
  accessToken: string;
  files: DriveFile[];
  mode: DriveLoadMode;
  fileNames: string[];
  imageCount: number;
  checkImageExists: (images: string) => Promise<boolean>;
}

const DriveFileSchema = z.object({
  mimeType: z.string().optional(),
  name: z.string(),
  id: z.string(),
});

const CLIENT_ID =
  "580075990041-l26k2d3c0nemmqiu3d3aag01npfrkn76.apps.googleusercontent.com";
const SCOPE =
  "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata";

function buildAuthorizationUrl(state: string, encodedRedirectUri: string) {
  return `https://accounts.google.com/o/oauth2/auth?client_id=${CLIENT_ID}&redirect_uri=${encodedRedirectUri}&scope=${SCOPE}&response_type=code&state=${state}`;
}

/**
 * Builds the Google authorization URL for the requested drive operation.
 * 요청된 드라이브 작업에 대한 Google 인증 URL을 생성함.
 */
function buildDriveAuthorizationUrl(type: DriveAuthType): string {
  const redirectUri =
    type === "reftoken" ? "https://sv.risuai.xyz/drive" : "https://risuai.xyz/";
  return buildAuthorizationUrl(type, encodeURIComponent(redirectUri));
}

/**
 * Builds the offline refresh-token authorization URL for the Tauri client.
 * Tauri 클라이언트를 위한 오프라인 리프레시 토큰 인증 URL을 생성함.
 */
function buildReftokenAuthorizationUrl(): string {
  const redirectUri = "https://sv.risuai.xyz/drive";
  return `${buildAuthorizationUrl("accesstauri", encodeURIComponent(redirectUri))}&access_type=offline&prompt=consent`;
}

export async function checkDriver(type: DriveAuthType) {
  if (type === "reftoken") return buildReftokenAuthorizationUrl();

  if (type === "save" || type === "load") {
    location.href = buildDriveAuthorizationUrl(type);
    return;
  }

  try {
    await runInteractiveDriveAuth(type);
  } catch (error) {
    console.error(error);
    void alertError(`Backup Error: ${error}`);
  }
}

async function runInteractiveDriveAuth(type: "loadtauri" | "savetauri") {
  const authorizationUrl = buildDriveAuthorizationUrl(type);
  if (isTauri) void openURL(authorizationUrl);
  else window.open(authorizationUrl);

  let code = await alertInput(m.pasteAuthCode());
  if (code.includes(" ")) {
    code = code.substring(code.lastIndexOf(" ")).trim();
  }

  if (type === "loadtauri") await loadDrive(code, "backup");
  else await backupDrive(code);
}

export async function checkDriverInit() {
  try {
    const loc = new URLSearchParams(location.search);
    const code = loc.get("code");
    if (!code) return false;
    return await handleDriveRedirectCode(loc, code);
  } catch (error) {
    console.error(error);
    void alertError(`Backup Error: ${error}`);
    const currentURL = new URL(location.href);
    currentURL.search = "";
    window.history.replaceState({}, "", currentURL.href);
    await sleep(100000);
    return false;
  }
}

async function handleDriveRedirectCode(
  loc: URLSearchParams,
  code: string,
): Promise<boolean> {
  const res = await fetch(
    hubURL + `/drive/token?code=${encodeURIComponent(code)}`,
  );
  if (res.status < 200 || res.status >= 300) {
    void alertError(await res.text());
    return true;
  }

  const json = parseJsonObjectLike(await res.json());
  const accessToken = readDriveAccessToken(json);
  const da = loc.get("state");
  if (da === "save") await backupDrive(accessToken);
  else if (da === "load") await loadDrive(accessToken, "backup");
  else if (da === "savetauri" || da === "loadtauri") {
    alertStore.set({
      type: "wait2",
      msg: `Copy and paste this Auth Code: ${accessToken}`,
    });
  } else if (da === "accesstauri") {
    alertStore.set({
      type: "wait2",
      msg: JSON.stringify(json ?? {}),
    });
  }
  return true;
}

/**
 * Parses an unknown JSON value into a loose JSON object, or `null`.
 * 알 수 없는 JSON 값을 느슨한 JSON 객체로 파싱하고 실패 시 `null`을 반환함.
 */
function parseJsonObjectLike(value: unknown) {
  const parsed = z.looseObject({}).safeParse(value);
  if (!parsed.success) return null;
  return parsed.data;
}

type DriveJsonObject = NonNullable<ReturnType<typeof parseJsonObjectLike>>;

function readDriveAccessToken(json: DriveJsonObject | null): string {
  if (json === null || !("access_token" in json)) return "";
  const token: unknown = json.access_token;
  return typeof token === "string" ? token : "";
}

let lastSaved: number = Number.parseInt(
  (typeof localStorage !== "undefined"
    ? localStorage.getItem("risu_lastsaved")
    : null) ?? "-1",
);

async function backupDrive(ACCESS_TOKEN: string) {
  alertProgress("Preparing Google Drive Backup...", 0);
  await sleep(10);

  const files: DriveFile[] = await getFilesInFolder(ACCESS_TOKEN);
  const fileNames = files.map((d) => d.name);

  const databaseSnapshot = await createDatabaseSnapshot();
  const coldStoragePayloads =
    await collectColdStorageBackupPayloads(databaseSnapshot);
  const unavailableColdStorageKeys = [
    ...coldStoragePayloads.missingKeys,
    ...coldStoragePayloads.invalidKeys,
  ];
  if (
    !(await confirmIncompleteColdStorageOperation(
      databaseSnapshot,
      unavailableColdStorageKeys,
      "backup",
    ))
  ) {
    return;
  }

  await uploadDriveAssets(ACCESS_TOKEN, fileNames);
  await uploadDriveColdStorage(ACCESS_TOKEN, fileNames, coldStoragePayloads);
  await uploadDriveDatabase(ACCESS_TOKEN, coldStoragePayloads);
  alertNormal("Success");
}

type DriveColdStoragePayloads = Awaited<
  ReturnType<typeof collectColdStorageBackupPayloads>
>;

async function uploadDriveAssets(
  ACCESS_TOKEN: string,
  fileNames: string[],
): Promise<void> {
  if (isTauri) await uploadTauriDriveAssets(ACCESS_TOKEN, fileNames);
  else await uploadStoredDriveAssets(ACCESS_TOKEN, fileNames);
}

/**
 * Uploads a Drive asset file only when its formatted name is not present yet.
 * 형식화된 이름이 아직 드라이브에 없는 에셋 파일만 업로드함.
 */
async function uploadDriveAssetIfMissing(
  ACCESS_TOKEN: string,
  fileNames: string[],
  key: string,
  readContent: () => Promise<Uint8Array>,
): Promise<void> {
  const formatedKey = newFormatKeys(key);
  if (fileNames.includes(formatedKey)) return;
  await createFileInFolder(
    ACCESS_TOKEN,
    formatedKey,
    await readContent(),
  );
}

async function uploadTauriDriveAssets(
  ACCESS_TOKEN: string,
  fileNames: string[],
): Promise<void> {
  const assets = await readDir("assets", { baseDir: BaseDirectory.AppData });
  const totalAssets = assets.length;
  let i = 0;
  for (const asset of assets) {
    i += 1;
    const percent = totalAssets > 0 ? (i / totalAssets) * 80 : 80;
    alertProgress(
      `Uploading Backup to Drive... (${i} / ${totalAssets})`,
      percent,
    );
    const key = asset.name;
    if (!key || asset.isDirectory) continue;

    await uploadDriveAssetIfMissing(ACCESS_TOKEN, fileNames, key, async () =>
      await readFile("assets/" + asset.name, {
        baseDir: BaseDirectory.AppData,
      }),
    );
  }
}

async function uploadStoredDriveAssets(
  ACCESS_TOKEN: string,
  fileNames: string[],
): Promise<void> {
  const keys = await forageStorage.keys();
  const totalKeys = keys.length;

  for (let i = 0; i < totalKeys; i++) {
    const percent = totalKeys > 0 ? ((i + 1) / totalKeys) * 80 : 80;
    alertProgress(
      `Uploading Backup to Drive... (${i + 1} / ${totalKeys})`,
      percent,
    );
    const key = keys[i];
    if (!key.startsWith("assets/")) continue;

    await uploadDriveAssetIfMissing(ACCESS_TOKEN, fileNames, key, async () =>
      await forageStorage.getItem(key),
    );
  }
}

async function uploadDriveColdStorage(
  ACCESS_TOKEN: string,
  fileNames: string[],
  coldStoragePayloads: DriveColdStoragePayloads,
): Promise<void> {
  const totalCold = coldStoragePayloads.payloads.length;
  for (let i = 0; i < totalCold; i++) {
    const payload = coldStoragePayloads.payloads[i];
    const percent = totalCold > 0 ? 80 + ((i + 1) / totalCold) * 10 : 80;
    alertProgress(
      `Uploading Cold Storage... (${i + 1} / ${totalCold})`,
      percent,
    );
    if (fileNames.includes(payload.backupName)) continue;

    await createFileInFolder(ACCESS_TOKEN, payload.backupName, payload.encoded);
  }
}

async function uploadDriveDatabase(
  ACCESS_TOKEN: string,
  coldStoragePayloads: DriveColdStoragePayloads,
): Promise<void> {
  const db = await createBackupDatabaseSnapshot();
  alertProgress(`Uploading Backup... (Compressing database)`, 92);
  await sleep(20);
  const coldStorageValues = new Map(
    coldStoragePayloads.payloads.map(
      (payload) => [payload.key, payload.value] as const,
    ),
  );
  const portableDb = buildPortableLocalBackupDatabase(
    db,
    "compatible",
    coldStorageValues,
  );
  const dbData = await encodeRisuSaveLegacyAsync(portableDb, "compression");

  alertProgress(`Uploading Backup... (Saving database)`, 96);
  await sleep(10);

  await createFileInFolder(
    ACCESS_TOKEN,
    `${(Date.now() / 1000).toFixed(0)}-database.risudat`,
    dbData,
  );
}

async function loadDrive(
  ACCESS_TOKEN: string,
  mode: DriveLoadMode,
): Promise<void | "noSync"> {
  if (mode === "backup") {
    alertStore.set({
      type: "wait",
      msg: "Loading Backup...",
    });
  }

  const files: DriveFile[] = await getFilesInFolder(ACCESS_TOKEN);
  const fileNames = files.map((d) => d.name);
  const sql = await getSqlStorage();
  const account = await sql.setting.get("account");
  const checkImageExists = createImageExistenceChecker(
    account?.useSync === true,
  );

  const selection = collectDatabaseCandidates(files, mode, lastSaved);
  if (selection.noSyncData && mode === "sync") return "noSync";

  if (selection.candidates.length === 0) {
    if (mode === "backup") location.search = "";
    return;
  }

  if (mode === "sync") {
    alertStore.set({
      type: "wait",
      msg: "Sync Data...",
    });
  }

  const db = await loadSelectedDriveDatabase(
    ACCESS_TOKEN,
    selection.candidates,
    mode,
  );
  const coldStorageRestoreFailures = await restoreDriveColdStorage(
    ACCESS_TOKEN,
    files,
    db,
    mode,
  );
  const confirmed = await confirmColdStorageRestoreFailures(
    db,
    coldStorageRestoreFailures,
    mode,
  );
  if (!confirmed) return;

  const requiredImages = await getUncleanables(db);
  await restoreDriveImages(
    {
      accessToken: ACCESS_TOKEN,
      files,
      mode,
      fileNames,
      imageCount: requiredImages.length,
      checkImageExists,
    },
    requiredImages,
  );

  await finalizeDriveRestore(db);
}

/**
 * Confirms whether a restore may continue despite cold storage failures.
 * 콜드 스토리지 실패가 있어도 복원을 계속할 수 있는지 확인함.
 */
async function confirmColdStorageRestoreFailures(
  db: DriveDatabaseSnapshot,
  failures: string[],
  mode: DriveLoadMode,
): Promise<boolean> {
  if (failures.length === 0) return true;
  if (mode === "sync") {
    void alertError(
      `Sync failed. ${failures.length} cold storage item(s) could not be restored.`,
    );
    return false;
  }
  return await confirmIncompleteColdStorageOperation(db, failures, "restore");
}

/**
 * Creates a memoized checker for whether an image asset already exists locally.
 * 이미지 에셋이 로컬에 이미 존재하는지 메모이제이션된 확인기를 생성함.
 */
function createImageExistenceChecker(useAccountSync: boolean) {
  let foragekeys: string[] = [];
  let loadedForageKeys = false;
  return async function checkImageExists(images: string): Promise<boolean> {
    if (useAccountSync) return false;

    if (isTauri) {
      return await exists(`assets/` + images, {
        baseDir: BaseDirectory.AppData,
      });
    }
    if (!loadedForageKeys) {
      foragekeys = await forageStorage.keys();
      loadedForageKeys = true;
    }
    return foragekeys.includes("assets/" + images);
  };
}

/**
 * Collects database backup candidates from the Drive file list for one mode.
 * 한 모드에 대해 드라이브 파일 목록에서 데이터베이스 백업 후보를 수집함.
 */
function collectDatabaseCandidates(
  files: DriveFile[],
  mode: DriveLoadMode,
  lastSavedTimestamp: number,
): { candidates: DriveDatabaseCandidate[]; noSyncData: boolean } {
  const candidates: DriveDatabaseCandidate[] = [];
  let noSyncData = true;
  const suffix = mode === "sync" ? "-database.risudat2" : "-database.risudat";

  for (const f of files) {
    if (!f.name.endsWith(suffix)) continue;
    const tm = Number.parseInt(f.name.split("-")[0]);
    if (Number.isNaN(tm)) continue;
    if (mode === "sync") {
      if (tm > lastSavedTimestamp) candidates.push({ file: f, timestamp: tm });
      noSyncData = false;
    } else {
      candidates.push({ file: f, timestamp: tm });
    }
  }

  candidates.sort((a, b) => b.timestamp - a.timestamp);
  return { candidates, noSyncData };
}

function parseDriveDatabaseSnapshot(value: unknown) {
  const parsed = legacyDatabaseSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid database backup");
  return parsed.data;
}

type DriveDatabaseSnapshot = ReturnType<typeof parseDriveDatabaseSnapshot>;

async function loadSelectedDriveDatabase(
  ACCESS_TOKEN: string,
  candidates: DriveDatabaseCandidate[],
  mode: DriveLoadMode,
): Promise<DriveDatabaseSnapshot> {
  if (mode === "sync") {
    const text = Buffer.from(
      await getFileData(ACCESS_TOKEN, candidates[0].file.id),
    ).toString("utf-8");
    const parsed: unknown = JSON.parse(text);
    return parseDriveDatabaseSnapshot(parsed);
  }
  return await selectBackupDriveDatabase(ACCESS_TOKEN, candidates);
}

async function selectBackupDriveDatabase(
  ACCESS_TOKEN: string,
  candidates: DriveDatabaseCandidate[],
): Promise<DriveDatabaseSnapshot> {
  const selectables: string[] = [];
  for (let i = 0; i < candidates.length; i++) {
    selectables.push(
      `Backup saved in ${new Date(candidates[i].timestamp * 1000).toLocaleString()}`,
    );
    if (selectables.length > 7) break;
  }
  const selectedIndex =
    (await alertSelect([m.loadLatest(), m.loadOthers()])) === "0"
      ? 0
      : Number.parseInt(await alertSelect(selectables));
  const selectedDb = candidates[selectedIndex].file;
  const decoded: unknown = await decodeRisuSave(
    await getFileData(ACCESS_TOKEN, selectedDb.id),
  );
  return parseDriveDatabaseSnapshot(decoded);
}

async function restoreDriveColdStorage(
  ACCESS_TOKEN: string,
  files: DriveFile[],
  db: DriveDatabaseSnapshot,
  mode: DriveLoadMode,
) {
  const coldKeys = await listColdDataKeys(db);
  const failures: string[] = [];
  for (let i = 0; i < coldKeys.length; i++) {
    const key = coldKeys[i];
    const names = new Set([
      getColdStorageBackupName(key),
      `coldstorage/${key}.json`,
      `${key}.json`,
    ]);
    const file = files.find((driveFile) => names.has(driveFile.name));
    if (!file) {
      console.warn(`Cold storage data not found in Drive backup: ${key}`);
      failures.push(key);
      continue;
    }
    alertStore.set({
      type: "wait",
      msg: `${mode === "sync" ? "Sync" : "Loading Backup"} Cold Storage... (${i + 1} / ${coldKeys.length})`,
    });
    if (!(await restoreDriveColdStorageItem(ACCESS_TOKEN, file, key))) {
      failures.push(key);
    }
  }
  return failures;
}

/**
 * Downloads and restores one cold storage item from its Drive file.
 * 드라이브 파일에서 콜드 스토리지 항목 하나를 다운로드해 복원함.
 */
async function restoreDriveColdStorageItem(
  ACCESS_TOKEN: string,
  file: DriveFile,
  key: string,
): Promise<boolean> {
  try {
    const jsonData: unknown = JSON.parse(
      new TextDecoder().decode(await getFileData(ACCESS_TOKEN, file.id)),
    );
    if (!isColdStorageBackupData(jsonData)) {
      console.warn(`Skipping invalid cold storage Drive item ${file.name}`);
      return false;
    }
    return await setColdStorageItem(key, jsonData);
  } catch (error) {
    console.error(`Failed to restore cold storage item ${key}:`, error);
    return false;
  }
}

async function restoreDriveImages(
  context: DriveImageRestoreContext,
  requiredImages: string[],
): Promise<void> {
  let ind = 0;
  for (const images of requiredImages) {
    ind += 1;
    await restoreSingleDriveImage(context, images, ind);
  }
}

async function restoreSingleDriveImage(
  context: DriveImageRestoreContext,
  images: string,
  ind: number,
): Promise<void> {
  const label = context.mode === "sync" ? "Sync Files" : "Loading Backup";
  for (let tries = 0; tries < 3; tries++) {
    const formatedImage =
      tries === 0 ? newFormatKeys(images) : formatKeys(images);
    showDriveImageProgress(context, ind, label);

    if (await context.checkImageExists(images)) return;
    if (formatedImage.length < 7) continue;

    if (!context.fileNames.includes(formatedImage)) {
      await reportDriveImageMissing(context, ind, formatedImage);
      continue;
    }

    if (await downloadDriveImageToFile(context, formatedImage, images)) return;
  }
}

/**
 * Shows the per-image progress alert for a Drive restore.
 * 드라이브 복원 시 이미지별 진행 알림을 표시함.
 */
function showDriveImageProgress(
  context: DriveImageRestoreContext,
  ind: number,
  label: string,
): void {
  alertStore.set({
    type: "wait",
    msg: `${label}... (${ind} / ${context.imageCount})`,
  });
}

/**
 * Reports a missing Drive image and pauses before the next retry.
 * 드라이브에 없는 이미지를 보고하고 다음 재시도 전에 일시 정지함.
 */
async function reportDriveImageMissing(
  context: DriveImageRestoreContext,
  ind: number,
  formatedImage: string,
): Promise<void> {
  alertStore.set({
    type: "wait",
    msg: `Loading Backup... (${ind} / ${context.imageCount}) (Error in ${formatedImage})`,
  });
  await sleep(1000);
}

/**
 * Writes one Drive image into local asset storage; true when a file matched.
 * 드라이브 이미지를 로컬 에셋 저장소에 기록하고 일치하는 파일이 있으면 true를 반환함.
 */
async function downloadDriveImageToFile(
  context: DriveImageRestoreContext,
  formatedImage: string,
  images: string,
): Promise<boolean> {
  let matched = false;
  for (const file of context.files) {
    if (file.name !== formatedImage) continue;
    const fData = await getFileData(context.accessToken, file.id);
    if (isTauri) {
      await writeFile(`assets/` + images, fData, {
        baseDir: BaseDirectory.AppData,
      });
    } else await forageStorage.setItem("assets/" + images, fData);
    matched = true;
  }
  return matched;
}

async function finalizeDriveRestore(
  db: DriveDatabaseSnapshot,
): Promise<void> {
  db.didFirstSetup = true;
  const storage = await getSqlStorage();
  await storage.replace(db);
  lastSaved = Date.now();
  localStorage.setItem("risu_lastsaved", `${lastSaved}`);

  if (isTauri) {
    void relaunch();
    alertStore.set({
      type: "wait",
      msg: "Success, Refreshing your app.",
    });
  } else {
    location.search = "";
    alertStore.set({
      type: "wait",
      msg: "Success, Refreshing your app.",
    });
    location.reload();
  }
}

function formatKeys(name: string) {
  return (
    getBasename(name)
      .replace(/_/g, "__")
      .replace(/\./g, "_d")
      .replace(/\//, "_s") + ".png"
  );
}

function newFormatKeys(name: string) {
  const n = getBasename(name);
  return n + ".bin";
}

async function getFilesInFolder(
  ACCESS_TOKEN: string,
  nextPageToken = "",
): Promise<DriveFile[]> {
  const url =
    `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=300` +
    nextPageToken;

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) throw new Error(`${response.status}`);

  const data = parseJsonObjectLike(await response.json());
  const files = parseDriveFileList(data === null ? undefined : data["files"]);
  const nextToken = data === null ? undefined : data["nextPageToken"];
  if (typeof nextToken === "string" && nextToken.length > 0) {
    return files.concat(
      await getFilesInFolder(ACCESS_TOKEN, `&pageToken=${nextToken}`),
    );
  }

  return files;
}

/**
 * Parses a Drive file listing payload into concrete DriveFile entries.
 * 드라이브 파일 목록 응답을 구체적인 DriveFile 항목으로 파싱함.
 */
function parseDriveFileList(value: unknown): DriveFile[] {
  if (!Array.isArray(value)) return [];
  const files: DriveFile[] = [];
  for (const item of value) {
    const parsed = DriveFileSchema.safeParse(item);
    if (!parsed.success) continue;
    files.push({
      mimeType: parsed.data.mimeType ?? "",
      name: parsed.data.name,
      id: parsed.data.id,
    });
  }
  return files;
}

async function createFileInFolder(
  accessToken: string,
  fileName: string,
  content: Uint8Array,
  mimeType = "application/octet-stream",
) {
  const metadata = {
    name: fileName,
    mimeType: mimeType,
    parents: ["appDataFolder"],
  };

  const body = new FormData();
  body.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
  );
  body.append("file", new Blob([new Uint8Array(content)], { type: mimeType }));

  const response = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      body: body,
    },
  );

  const result: unknown = await response.json();

  if (response.ok) return result;
  console.error("Error creating file:", result);
  throw new Error(readDriveApiErrorMessage(result));
}

/**
 * Extracts the Drive API error message from an unknown response payload.
 * 알 수 없는 응답 페이로드에서 Drive API 오류 메시지를 추출함.
 */
function readDriveApiErrorMessage(result: unknown): string {
  const parsed = parseJsonObjectLike(result);
  const error = parsed === null ? undefined : parsed["error"];
  const errorObject =
    typeof error === "object" && error !== null
      ? parseJsonObjectLike(error)
      : null;
  const message =
    errorObject === null ? undefined : errorObject["message"];
  return typeof message === "string" ? message : "Drive API error";
}

const baseNameRegex = /\\/g;
function getBasename(data: string) {
  const splited = data.replace(baseNameRegex, "/").split("/");
  const lasts = splited[splited.length - 1];
  return lasts;
}

async function getFileData(ACCESS_TOKEN: string, fileId: string) {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;

  const request = {
    method: "GET",
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
    },
  };

  const response = await fetch(url, request);

  if (!response.ok) {
    throw new Error("Error in response when reading files in folder");
  }
  return new Uint8Array(await response.arrayBuffer());
}