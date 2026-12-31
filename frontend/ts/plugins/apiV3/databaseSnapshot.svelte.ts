import type { RisuModule } from "@risuai/protocol/domain/legacy/module.ts";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { LegacyCharacter } from "../legacyObjects";
import {
  DATABASE_BATCH_OPERATIONS,
  SnapshotEncoder,
} from "../boundaries/snapshot";
import type { SnapshotOperation } from "./databaseTransfer";
import {
  isPluginDatabaseKey,
  type PluginDatabaseFields,
} from "./host/databaseTypes";

export { DATABASE_BATCH_OPERATIONS };

type SnapshotSourceValue =
  | RisuPlugin[]
  | LegacyCharacter[]
  | RisuModule[]
  | PluginDatabaseFields[keyof PluginDatabaseFields]
  | undefined;

type SnapshotSourceEntry = {
  key: string;
  read: () => SnapshotSourceValue | Promise<SnapshotSourceValue>;
  asynchronous: boolean;
};

// Host-only envelope. Ordinary arrays/objects are traversed, not deep-copied.
// Plain data uses bounded batches. Opaque native leaves are cloned together to
// preserve their shared children; the final graph is assembled in the iframe.
export class DatabaseSnapshotTransfer {
  constructor(
    private source:
      | (() => Iterable<SnapshotSourceEntry>)
      | undefined,
  ) {}

  async send(post: (operations: SnapshotOperation[]) => void): Promise<void> {
    const source = this.source;
    this.source = undefined;
    if (!source) throw new Error("Database snapshot already transferred");
    const encoder = new SnapshotEncoder(post, (value) => $state.snapshot(value));
    // Traverse each key synchronously. Await only the existing lazy plugin load,
    // at its original position in allowedKeys, preserving legacy read timing.
    for (const entry of source()) {
      const root = entry.asynchronous ? await entry.read() : entry.read();
      encoder.emit(["root", entry.key, encoder.encodeRoot(root)]);
      encoder.flush();
    }
    // Map/Set snapshots retain raw child references, even across allowed keys.
    // Clone opaque leaves together to preserve their native identity relations.
    if (encoder.nativeOperations.length) post(encoder.nativeOperations);
  }
}

/**
 * Inputs for {@link prepareDatabaseSnapshot}.
 * {@link prepareDatabaseSnapshot}의 입력.
 */
export type DatabaseSnapshotSource = {
  database: Partial<PluginDatabaseFields>;
  allowedKeys: readonly string[];
  loadPlugins: () => Promise<RisuPlugin[]>;
  includeOnly?: string[] | "all";
  loadCharacters?: () => Promise<LegacyCharacter[]>;
  loadModules?: () => Promise<RisuModule[]>;
};

/**
 * Resolves how one snapshot key is read, including lazy asynchronous loads.
 * 스냅샷 키 하나를 어떻게 읽을지, 지연 비동기 로드를 포함해 확인함.
 *
 * @param key - Database key to resolve. 확인할 데이터베이스 키.
 * @param source - Snapshot source inputs. 스냅샷 소스 입력.
 * @returns Read function and whether it is asynchronous. 읽기 함수와 비동기
 * 여부.
 */
function resolveSnapshotEntry(
  key: string,
  source: DatabaseSnapshotSource,
): SnapshotSourceEntry {
  if (key === "plugins") {
    return { key, read: source.loadPlugins, asynchronous: true };
  }
  if (key === "characters" && source.loadCharacters) {
    return { key, read: source.loadCharacters, asynchronous: true };
  }
  if (key === "modules" && source.loadModules) {
    return { key, read: source.loadModules, asynchronous: true };
  }
  return {
    key,
    read: () => {
      const parsed = isPluginDatabaseKey(key);
      return parsed ? source.database[parsed] : undefined;
    },
    asynchronous: false,
  };
}

/**
 * Prepares a bounded snapshot transfer over the allowed database keys.
 * 허용된 데이터베이스 키들에 대해 제한된 스냅샷 전송을 준비함.
 *
 * @param source - Snapshot source inputs. 스냅샷 소스 입력.
 * @returns Transfer handle for sending the snapshot. 스냅샷을 전송할 전송 핸들.
 */
export function prepareDatabaseSnapshot(
  source: DatabaseSnapshotSource,
): DatabaseSnapshotTransfer {
  const includeOnly = source.includeOnly ?? "all";
  const keys = source.allowedKeys.filter(
    (key) => includeOnly === "all" || includeOnly.includes(key),
  );
  return new DatabaseSnapshotTransfer(function* () {
    for (const key of keys) {
      yield resolveSnapshotEntry(key, source);
    }
  });
}
