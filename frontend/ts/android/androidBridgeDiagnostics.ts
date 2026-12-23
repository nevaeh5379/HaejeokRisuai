type NativePromise = (
  plugin: string,
  method: string,
  options?: unknown,
) => Promise<unknown>;

export interface DiagnosticBridge {
  nativePromise?: NativePromise;
  /** Structural anchor so Capacitor's public global type stays assignable. */
  getPlatform?: () => string;
}

const REQUEST_STRING_THRESHOLD = 128 * 1024;
const SCAN_LIMIT = 100_000;
const MAX_DEPTH = 32;
const calls = new Set([
  "NativeSqlite.executeBatch",
  "NativeSqlite.queryStreamOpen",
  "NativeSqlite.queryBatch",
  "NativeSqlite.query",
  "NativeSqlite.restoreAppend",
  "StreamedFetch.streamedFetch",
  "CapacitorHttp.request",
  "CapacitorHttp.get",
  "CapacitorHttp.post",
  "CapacitorHttp.put",
  "CapacitorHttp.patch",
  "CapacitorHttp.delete",
  "Filesystem.writeFile",
  "Filesystem.appendFile",
  "StreamFileWriter.write",
  "StreamFileWriter.writeText",
  "StreamFileWriter.writeAssets",
  "NativeIntegration.updateRecentChatWidget",
  "NativeIntegration.updateShortcuts",
  "NativeImage.prepareThumbnails",
  "NativeChat.complete",
  "NativeChat.showNotification",
]);

/** Reads an own data property without executing getters or walking prototypes. */
function readOwnValue(target: unknown, key: string): unknown {
  if (!target || typeof target !== "object") return undefined;
  const value: unknown = Object.getOwnPropertyDescriptor(target, key)?.value;
  return value;
}

interface SizeState {
  chars: number;
  max: number;
  array: number;
  visited: number;
  limited: boolean;
}

function visitString(state: SizeState, value: string): void {
  state.chars += value.length;
  state.max = Math.max(state.max, value.length);
}

function visitValue(
  state: SizeState,
  value: unknown,
  depth: number,
  ancestors: WeakSet<object>,
): void {
  if (++state.visited > SCAN_LIMIT || depth > MAX_DEPTH) {
    state.limited = true;
    return;
  }
  if (typeof value === "string") {
    visitString(state, value);
    return;
  }
  if (!value || typeof value !== "object") return;
  if (ancestors.has(value)) return;
  ancestors.add(value);
  if (Array.isArray(value)) visitArrayEntries(state, value, depth, ancestors);
  else visitObjectEntries(state, value, depth, ancestors);
  ancestors.delete(value);
}

function visitArrayEntries(
  state: SizeState,
  value: unknown,
  depth: number,
  ancestors: WeakSet<object>,
): void {
  if (!Array.isArray(value)) return;
  state.array = Math.max(state.array, value.length);
  for (let index = 0; index < value.length && !state.limited; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor) visitValue(state, undefined, depth + 1, ancestors);
    else if ("value" in descriptor) {
      visitValue(state, descriptor.value, depth + 1, ancestors);
    } else state.limited = true;
  }
}

function visitObjectEntries(
  state: SizeState,
  value: object,
  depth: number,
  ancestors: WeakSet<object>,
): void {
  for (const key in value) {
    if (state.limited) break;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor?.enumerable) {
      // Don't execute a getter a second time for diagnostics.
      if ("value" in descriptor) {
        visitValue(state, descriptor.value, depth + 1, ancestors);
      } else state.limited = true;
    }
  }
}

/** Counts lengths only: no serialization, content, object keys or SQL in reports. */
function requestSize(options: unknown) {
  const state: SizeState = {
    chars: 0,
    max: 0,
    array: 0,
    visited: 0,
    limited: false,
  };
  const ancestors = new WeakSet<object>();
  visitValue(state, options, 0, ancestors);
  return {
    chars: state.chars,
    max: state.max,
    array: state.array,
    limited: state.limited,
  };
}

const installed = new WeakSet<DiagnosticBridge>();

const TABLE_REGEX = /(?:INSERT INTO|UPDATE|DELETE FROM)\s+([a-z_]+)/i;
const DOMAIN_TABLE_PREFIXES = [
  "module_",
  "character_",
  "chat_",
  "message_",
  "setting_",
  "cold_",
] as const;

/** Maps a SQL table name onto a fixed diagnostic domain label. */
function domainForTable(table: string): string {
  let domain = "other";
  for (const prefix of DOMAIN_TABLE_PREFIXES) {
    if (table.startsWith(prefix)) domain = prefix.slice(0, -1);
  }
  if (table === "system_settings") domain = "setting";
  if (table === "bot_presets") domain = "preset";
  if (table === "plugin_custom_storage") domain = "plugin-storage";
  if (table === "plugin_records" || table === "plugin_scripts") {
    domain = "plugin";
  }
  return domain;
}

function bindStringChars(bind: unknown, sqlLength: number): number {
  let chars = sqlLength;
  if (!Array.isArray(bind)) return chars;
  const limit = Math.min(bind.length, SCAN_LIMIT);
  for (let index = 0; index < limit; index++) {
    const value = readOwnValue(bind, String(index));
    if (typeof value === "string") chars += value.length;
  }
  return chars;
}

/** Sizes one statement's SQL plus bind values; null when not a SQL statement. */
function statementChars(statement: unknown): number | null {
  const sql = readOwnValue(statement, "sql");
  const bind = readOwnValue(statement, "bind");
  if (typeof sql !== "string" || !Array.isArray(bind)) return null;
  return bindStringChars(bind, sql.length);
}

/** Identify the largest generated SQL statement using fixed domain labels only. */
function writeDomain(options: unknown): string {
  if (!options || typeof options !== "object") return "other";
  const statements = readOwnValue(options, "statements");
  if (!Array.isArray(statements)) return "other";
  let largest = 0;
  let domain = "other";
  for (const statement of statements.slice(0, 48)) {
    const chars = statementChars(statement);
    if (chars === null || chars <= largest) continue;
    largest = chars;
    const sql = readOwnValue(statement, "sql");
    const table = typeof sql === "string" ? TABLE_REGEX.exec(sql)?.[1] : null;
    domain = table ? domainForTable(table) : "other";
  }
  return domain;
}

/**
 * Capacitor's registered Promise methods dispatch through this shared function.
 * Persist a tiny checkpoint BEFORE a large request reaches MessageHandler's
 * JSON parser, where an OOM occurs before any plugin method can record it.
 */
export function installAndroidBridgeDiagnostics(bridge: DiagnosticBridge) {
  if (!bridge.nativePromise || installed.has(bridge)) return;
  installed.add(bridge);
  const original = bridge.nativePromise;
  let request = 0;
  bridge.nativePromise = (plugin, method, options) => {
    if (plugin === "CrashGuard") {
      return original.call(bridge, plugin, method, options);
    }

    const stage = buildStage(plugin, method, options, () => ++request);
    if (!stage) return original.call(bridge, plugin, method, options);
    return (async () => {
      try {
        await original.call(bridge, "CrashGuard", "checkpoint", { stage });
      } catch {
        // Older shells without diagnostics still execute the request.
      }
      return original.call(bridge, plugin, method, options);
    })();
  };
}

/** Builds the checkpoint stage string for an oversized request, if any. */
function buildStage(
  plugin: string,
  method: string,
  options: unknown,
  nextRequest: () => number,
): string | undefined {
  let stage: string | undefined;
  try {
    const size = requestSize(options);
    // Restore's existing bounded chunks are expected; don't fill the journal
    // with thousands of checkpoints during a backup import.
    const restoreChunk = plugin === "NativeSqlite" && method === "restoreAppend";
    if (
      size.limited ||
      size.chars >=
        (restoreChunk ? 256 * 1024 + 128 : REQUEST_STRING_THRESHOLD)
    ) {
      const call = `${plugin}.${method}`;
      const name = calls.has(call) ? call : "other";
      stage = `bridge:req=${nextRequest()} ${name} strChars=${size.chars} maxStr=${size.max} maxArray=${size.array} limited=${Number(size.limited)}`;
      if (call === "NativeSqlite.executeBatch") {
        stage += ` domain=${writeDomain(options)}`;
      }
    }
  } catch {
    // Diagnostics must not change how the original bridge handles options.
  }
  return stage;
}