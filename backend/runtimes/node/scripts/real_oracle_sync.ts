import * as fs from "fs";
import * as path from "path";
import * as fflate from "fflate";
import { Unpackr } from "msgpackr/index-no-eval";
import { OracleStorage } from "../storage/oracle/oracleStorage.ts";
import {
  loadOracleEnvFile,
  readOracleConfigFromEnv,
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
    if (info.stage === "bulk_insert") {
      const pct = Math.round((info.current / info.total) * 100);
      process.stdout.write(
        `\r⏳ [${elapsed}s] ${info.table}: ${info.current} / ${info.total} (${pct}%)        `,
      );
      if (info.current >= info.total) console.log();
      return;
    }
    console.log(`\n⏳ [${elapsed}s] [${info.percent || 0}%] ${info.message}`);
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

/** Creates and initializes the Oracle storage client. */
async function createOracleStorage(config, options, label) {
  const storage = new OracleStorage({
    user: config.user,
    password: config.password,
    tnsAlias: config.tnsAlias,
    walletPath: config.walletPath,
    walletPassword: config.walletPassword,
    poolMax: options.poolMax || 10,
    enabled: true,
  });
  await storage.initialize();
  console.log(`${label} OracleStorage initialized successfully.`);
  return storage;
}

/** Runs the post-sync shallow verification against the Oracle DB. */
async function shallowVerifyOracle(storage, label) {
  console.log(`${label} Testing loadStartupData() from Oracle DB...`);
  const loaded = await storage.loadStartupData();
  console.log(
    `${label} Verification succeeded! Loaded characters: ${loaded.characters?.length}, Revision: ${loaded.revision}`,
  );
}

/** Validates Oracle credentials read from the environment. */
function requireOracleCredentials(config) {
  if (!config.user || !config.password || !config.tnsAlias) {
    throw new Error(
      "Oracle DB credentials not found. Please set ORACLE_USER, ORACLE_PASSWORD, ORACLE_TNS_ALIAS or configure .env.oracle",
    );
  }
}

/** Closes storage and returns the --dry-run summary. */
async function finishDryRun(storage, allChars, allChatsForSync, allMessagesForSync) {
  console.log("[Oracle Sync] --dry-run specified. Skipping DB sync.");
  await storage.close();
  return {
    dryRun: true,
    characters: allChars.length,
    chats: allChatsForSync.length,
    messages: allMessagesForSync.length,
  };
}

/**
 * Uploads a RisuAI backup .bin file to Oracle Database.
 */
async function syncBackupToOracle(backupPath, options = {}) {
  if (options.envPath) loadOracleEnvFile(options.envPath);
  else loadOracleEnvFile();

  const config = readOracleConfigFromEnv();
  requireOracleCredentials(config);

  console.log("[Oracle Sync] Connecting to Oracle Database:", {
    user: config.user,
    tns: config.tnsAlias,
    walletPath: config.walletPath || "(default)",
  });

  const storage = await createOracleStorage(config, options, "[Oracle Sync]");

  const db = parseAndDecodeBackup(backupPath, "[Oracle Sync]");

  const rootUpserts = collectRootUpserts(db);
  const allChars = collectCharacters(db);
  const { allChatsForSync, allMessagesForSync } = collectChatsAndMessages(db);

  console.log(
    `[Oracle Sync] Payload summary: ${allChars.length} characters, ${allChatsForSync.length} chats, ${allMessagesForSync.length} messages, ${rootUpserts.length} settings`,
  );

  if (options.dryRun) {
    return finishDryRun(storage, allChars, allChatsForSync, allMessagesForSync);
  }

  const currentMeta = await storage.getState();
  console.log("[Oracle Sync] Current Oracle DB meta:", currentMeta);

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
    "[Oracle Sync] Executing storage.sync() against Oracle Database...",
  );
  const startTime = Date.now();
  const result = await storage.sync(syncPayload, {
    onProgress: createProgressReporter(startTime),
  });
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(
    `\n🎉 Real Oracle sync SUCCESS! Result:`,
    result,
    `(took ${duration}s)\n`,
  );

  if (options.shallowVerify !== false) {
    await shallowVerifyOracle(storage, "[Oracle Sync]");
  }

  await storage.close();
  console.log("[Oracle Sync] Connection closed cleanly.");
  return result;
}

/** Consumes the value following a value-taking CLI flag, if present. */
function parseValueFlag(options, arg, next) {
  if (arg === "--env" && next !== undefined) {
    options.envPath = next;
    return true;
  }
  if ((arg === "--file" || arg === "-f") && next !== undefined) {
    options.filePath = next;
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
  return false;
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  const options = {
    filePath: null,
    envPath: null,
    dryRun: false,
    shallowVerify: true,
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
RisuAI Oracle Database Sync Tool
================================
Uploads and synchronizes RisuAI backup archives (.bin) to an Oracle Database.

Usage:
  node server/node/real_oracle_sync.ts [backup-file.bin] [options]

Options:
  --file, -f <path>    Path to .bin backup archive file
  --env <path>         Path to Oracle .env file (default: .env.oracle or active env)
  --dry-run            Parse and validate archive without executing DB sync
  --no-shallow         Skip post-sync shallow verification test
  --help, -h           Show this help message

Environment Variables:
  ORACLE_USER          Oracle DB username
  ORACLE_PASSWORD      Oracle DB password
  ORACLE_TNS_ALIAS     TNS Alias (from tnsnames.ora)
  ORACLE_WALLET_PATH   Path to Oracle Wallet directory
  HAEJEOK_BACKUP_PATH   Default backup file path to use if none specified

Examples:
  node server/node/real_oracle_sync.ts path/to/backup.bin
  node server/node/real_oracle_sync.ts --file ./my_backup.bin --dry-run
  node server/node/real_oracle_sync.ts backup.bin --env /path/to/.env.oracle
`);
}

async function main() {
  const opts = parseCliArgs();
  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  const targetFile = opts.filePath || process.env.HAEJEOK_BACKUP_PATH;
  if (!targetFile) {
    printUsage();
    console.error(
      "Error: Please specify the path to a .bin backup archive file.\n",
    );
    process.exit(1);
  }

  await syncBackupToOracle(targetFile, opts);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("\n❌ FAILED with error:", err);
    process.exit(1);
  });
}

export { decodeRisuDb, parseBackupArchive, syncBackupToOracle };