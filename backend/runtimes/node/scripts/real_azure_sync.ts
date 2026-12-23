const __dirname = import.meta.dirname;
import * as fs from "fs";
import * as path from "path";
import * as fflate from "fflate";
import { Unpackr } from "msgpackr/index-no-eval";
import { AzureStorage } from "../storage/azure/azureStorage.ts";
import {
  loadAzureEnvFile,
  readAzureConfigFromEnv,
} from "../storage/storageDriver.ts";

const unpackr = new Unpackr({
  int64AsType: "number",
  useRecords: false,
});

const magicCompressedHeader = new Uint8Array([
  0, 82, 73, 83, 85, 83, 65, 86, 69, 0, 8,
]);
const magicHeader = new Uint8Array([0, 82, 73, 83, 85, 83, 65, 86, 69, 0, 7]);

/**
 * Decodes RisuAI database buffer (compressed or raw msgpack).
 */
function decodeRisuDb(data) {
  let isCompressed = true;
  for (let i = 0; i < magicCompressedHeader.length; i++) {
    if (data[i] !== magicCompressedHeader[i]) {
      isCompressed = false;
      break;
    }
  }

  if (isCompressed) {
    const raw = data.slice(magicCompressedHeader.length);
    const decompressed = fflate.decompressSync(raw);
    return unpackr.decode(decompressed);
  }

  let isRaw = true;
  for (let i = 0; i < magicHeader.length; i++) {
    if (data[i] !== magicHeader[i]) {
      isRaw = false;
      break;
    }
  }

  if (isRaw) {
    const raw = data.slice(magicHeader.length);
    return unpackr.decode(raw);
  }

  return unpackr.decode(data);
}

/**
 * Streaming parser for RisuAI .bin backup archive files (\> 2GB safe).
 * RisuAI .bin 백업 아카이브 파일용 스트리밍 파서(2GB 초과 파일 지원).
 */
function parseBackupArchive(filePath) {
  const resolvedPath = path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Backup file not found at: ${resolvedPath}`);
  }

  const fd = fs.openSync(resolvedPath, "r");
  const stat = fs.fstatSync(fd);
  let offset = 0;
  const lenBuf = Buffer.alloc(4);
  let dbData = null;
  let entryCount = 0;
  try {
    while (offset < stat.size) {
      if (offset + 4 > stat.size) break;
      const bytesRead = fs.readSync(fd, lenBuf, 0, 4, offset);
      if (bytesRead < 4) break;
      offset += 4;
      const nameLen = lenBuf.readUInt32LE(0);
      if (nameLen === 0 || nameLen > 1024 * 1024) break;

      const nameBuf = Buffer.alloc(nameLen);
      fs.readSync(fd, nameBuf, 0, nameLen, offset);
      offset += nameLen;
      const entryName = nameBuf.toString("utf8");
      entryCount++;

      fs.readSync(fd, lenBuf, 0, 4, offset);
      offset += 4;
      const dataLen = lenBuf.readUInt32LE(0);

      if (entryName === "database.risudat") {
        dbData = Buffer.alloc(dataLen);
        fs.readSync(fd, dbData, 0, dataLen, offset);
      }
      offset += dataLen;
    }
  } finally {
    fs.closeSync(fd);
  }

  if (!dbData) {
    throw new Error(
      `database.risudat not found inside archive: ${resolvedPath}`,
    );
  }

  return { dbData, entryCount, fileSize: stat.size };
}

/** Collects root-level (non-character) settings upserts from the decoded DB. */
function collectRootUpserts(db) {
  return Object.keys(db)
    .filter((k) => !["characters"].includes(k))
    .map((k) => ({ key: k, value: db[k] }));
}

/** Collects character entries from the decoded DB. */
function collectCharacters(db) {
  return (db.characters || []).map((char, i) => ({
    id: char.chaId || `char-${i}`,
    position: i,
    data: char,
  }));
}

/** Collects message entries for a single chat. */
function collectChatMessages(c, messagesForSync) {
  if (!c.message) return;
  for (let k = 0; k < c.message.length; k++) {
    messagesForSync.push({
      id: c.message[k].id || `msg-${k}`,
      chatId: c.id,
      position: k,
      data: c.message[k],
    });
  }
}

/** Collects all chats and messages across every character in the decoded DB. */
function collectChatsAndMessages(db) {
  const allChatsForSync = [];
  const allMessagesForSync = [];
  for (const char of db.characters || []) {
    if (!char.chats) continue;
    char.chats.forEach((c, j) => {
      allChatsForSync.push({
        id: c.id || `chat-${j}`,
        characterId: char.chaId,
        position: j,
        data: c,
      });
      collectChatMessages(c, allMessagesForSync);
    });
  }
  return { allChatsForSync, allMessagesForSync };
}

/** Creates the sync progress reporter writing to stdout. */
function createProgressReporter(startTime) {
  return (info) => {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`⏳ [${elapsed}s] [${info.stage}] ${info.message}`);
  };
}

/** Parses and decodes the backup archive, logging progress along the way. */
function parseAndDecodeBackup(backupPath, label) {
  console.log(`${label} Parsing backup archive: ${backupPath}...`);
  const { dbData, entryCount, fileSize } = parseBackupArchive(backupPath);
  const sizeMb = (fileSize / (1024 * 1024)).toFixed(2);
  console.log(
    `${label} Archive parsed (${sizeMb} MB, ${entryCount} total entries).`,
  );
  console.log(`${label} Decoding database.risudat...`);
  const db = decodeRisuDb(new Uint8Array(dbData));
  console.log(`${label} Decoded ${db.characters?.length || 0} characters.`);
  return db;
}

/** Creates and initializes the Azure SQL storage client. */
async function createAzureStorage(config, options, label) {
  const storage = new AzureStorage({
    server: config.server,
    database: config.database,
    user: config.user,
    password: config.password,
    port: config.port,
    poolMax: options.poolMax || 10,
    enabled: true,
  });
  await storage.initialize();
  console.log(`${label} AzureStorage initialized successfully.`);
  return storage;
}

/** Runs the post-sync shallow verification against the Azure SQL DB. */
async function shallowVerifyAzure(storage, label) {
  console.log(`${label} Testing loadStartupData() from Azure SQL DB...`);
  const loaded = await storage.loadStartupData();
  console.log(
    `${label} Startup verification succeeded! Loaded characters: ${loaded.characters?.length}, Revision: ${loaded.revision}`,
  );
}

/** Validates Azure SQL credentials read from the environment. */
function requireAzureCredentials(config) {
  if (
    !config.server ||
    !config.database ||
    !config.user ||
    !config.password
  ) {
    throw new Error(
      "Azure SQL DB credentials not found. Please set AZURE_HOST, AZURE_DATABASE, AZURE_USERNAME, AZURE_PASSWORD or configure .env.azure",
    );
  }
}

/** Runs the post-sync full verification snapshot check. */
async function runFullVerify(storage) {
  console.log(
    "[Azure Sync] Testing exportDatabaseSnapshot() with messages from Azure SQL DB...",
  );
  const fullLoaded = await storage.exportDatabaseSnapshot();
  let totalLoadedChats = 0;
  let totalLoadedMessages = 0;
  for (const c of fullLoaded.database?.characters || []) {
    if (!c.chats) continue;
    totalLoadedChats += c.chats.length;
    for (const ch of c.chats) {
      if (ch.message) totalLoadedMessages += ch.message.length;
    }
  }

  console.log(
    `[Azure Sync] Full verification succeeded! Characters: ${fullLoaded.database?.characters?.length}, Chats: ${totalLoadedChats}, Messages: ${totalLoadedMessages}`,
  );
}

/** Closes storage and returns the --dry-run summary. */
async function finishDryRun(storage, allChars, allChatsForSync, allMessagesForSync) {
  console.log("[Azure Sync] --dry-run specified. Skipping DB sync.");
  await storage.close();
  return {
    dryRun: true,
    characters: allChars.length,
    chats: allChatsForSync.length,
    messages: allMessagesForSync.length,
  };
}

/**
 * Uploads a RisuAI backup .bin file to Azure SQL Database.
 */
async function syncBackupToAzure(backupPath, options = {}) {
  if (options.envPath) loadAzureEnvFile(options.envPath);
  else loadAzureEnvFile();

  const config = readAzureConfigFromEnv();
  requireAzureCredentials(config);

  console.log("[Azure Sync] Connecting to Azure SQL Database:", {
    server: config.server,
    database: config.database,
    user: config.user,
  });

  const storage = await createAzureStorage(config, options, "[Azure Sync]");

  const db = parseAndDecodeBackup(backupPath, "[Azure Sync]");

  const rootUpserts = collectRootUpserts(db);
  const allChars = collectCharacters(db);
  const { allChatsForSync, allMessagesForSync } = collectChatsAndMessages(db);

  console.log(
    `[Azure Sync] Payload summary: ${allChars.length} characters, ${allChatsForSync.length} chats, ${allMessagesForSync.length} messages, ${rootUpserts.length} settings`,
  );

  if (options.dryRun) {
    return finishDryRun(storage, allChars, allChatsForSync, allMessagesForSync);
  }

  const currentMeta = await storage.getState();
  console.log("[Azure Sync] Current Azure DB meta:", currentMeta);

  const syncPayload = {
    baseRevision: currentMeta.revision,
    replaceAll: options.replaceAll !== false,
    root: { upserts: rootUpserts, deletes: [] },
    characters: allChars,
    characterIds: allChars.map((c) => c.id),
    chats: allChatsForSync,
    chatManifests: [],
    messages: allMessagesForSync,
    messageManifests: [],
  };

  console.log(
    "[Azure Sync] Executing storage.sync() against Azure SQL Database...",
  );
  const startTime = Date.now();
  const result = await storage.sync(syncPayload, {
    onProgress: createProgressReporter(startTime),
  });
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(
    `\n🎉 Real Azure SQL sync SUCCESS! Result:`,
    result,
    `(took ${duration}s)\n`,
  );

  if (options.shallowVerify !== false) {
    await shallowVerifyAzure(storage, "[Azure Sync]");
  }

  if (options.fullVerify) await runFullVerify(storage);

  await storage.close();
  console.log("[Azure Sync] Connection closed cleanly.");
  return result;
}

/** Consumes the value following a value-taking CLI flag, if present. */
function parseValueFlag(options, arg, next) {
  if (arg === "--env" && next !== undefined) {
    options.envPath = next;
    return true;
  }
  return false;
}

/** Applies a boolean CLI flag to the parsed options object. */
function applyBooleanFlag(options, arg) {
  if (arg === "--help" || arg === "-h") {
    options.help = true;
    return true;
  }
  if (arg === "--dry-run") {
    options.dryRun = true;
    return true;
  }
  if (arg === "--no-shallow") {
    options.shallowVerify = false;
    return true;
  }
  if (arg === "--no-full") {
    options.fullVerify = false;
    return true;
  }
  return false;
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  const options = {
    filePath: null,
    envPath: null,
    dryRun: false,
    shallowVerify: true,
    fullVerify: true,
    help: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (applyBooleanFlag(options, arg)) continue;
    const next = i + 1 < args.length ? args[i + 1] : undefined;
    if (parseValueFlag(options, arg, next)) i++;
    else if (!arg.startsWith("-") && !options.filePath) options.filePath = arg;
  }

  return options;
}

function printUsage() {
  console.log(`
RisuAI Real Azure SQL Sync & Verification CLI

Usage:
  node real_azure_sync.ts [options] [path/to/backup.bin]

Options:
  --dry-run        Parse backup archive and validate payload without writing to Azure SQL
  --no-shallow     Skip post-sync shallow verification
  --no-full        Skip post-sync full verification (with messages)
  --env <path>     Path to custom .env file (default: .env.azure)
  --help, -h       Show this help message

Default backup file search:
  1. CLI argument
  2. Binary1.bin
  3. save/backup.bin
`);
}

function findDefaultBackupFile(options) {
  const defaultCandidates = [
    options.filePath,
    path.join(process.cwd(), "Binary1.bin"),
    path.join(process.cwd(), "save", "backup.bin"),
    path.join(__dirname, "../../../Binary1.bin"),
  ].filter(Boolean);

  for (const candidate of defaultCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function main() {
  const options = parseCliArgs();

  if (options.help) {
    printUsage();
    process.exit(0);
  }

  const backupFile = findDefaultBackupFile(options);
  if (!backupFile) {
    console.error(
      "Error: No backup .bin file found. Specify path via argument: node real_azure_sync.ts Binary1.bin",
    );
    process.exit(1);
  }

  await syncBackupToAzure(backupFile, options);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("\n❌ Azure SQL Sync failed with error:", err);
    process.exit(1);
  });
}

export { syncBackupToAzure, parseBackupArchive, decodeRisuDb };