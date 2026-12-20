import type { SqlCommit } from "@risuai/protocol/src/sqlCommit.ts";

/** A legacy module entry that carries a usable string `id`. */
type LegacyModule = { id: string; data: object };

/**
 * Parses one untrusted legacy module entry into `{ id, data }`, or `null`
 * when the entry is not an object with a string `id`.
 */
function parseLegacyModule(module: unknown): LegacyModule | null {
  if (!module || typeof module !== "object") return null;
  if (!("id" in module) || typeof module.id !== "string") return null;
  return { id: module.id, data: module };
}

export function mergeLegacyModulesIntoCommit(
  commit: SqlCommit,
  legacyModules: unknown,
): void {
  if (!commit.modules || !Array.isArray(legacyModules)) return;

  const migrated = legacyModules.flatMap((module: unknown) => {
    const parsed = parseLegacyModule(module);
    return parsed ? [parsed] : [];
  });

  const deleted = new Set(commit.modules.deletes);
  const changed = new Set(commit.modules.upserts.map((entry) => entry.id));
  const inferredOrder = [
    ...migrated.map((module) => module.id).filter((id) => !deleted.has(id)),
    ...commit.modules.upserts
      .map((entry) => entry.id)
      .filter((id) => !deleted.has(id)),
  ];
  const order = commit.modules.order ?? [...new Set(inferredOrder)];
  const positions = new Map(order.map((id, position) => [id, position]));
  const entries = migrated.flatMap((module) => {
    if (deleted.has(module.id) || changed.has(module.id)) return [];
    return [
      {
        id: module.id,
        position: positions.get(module.id) ?? 0,
        data: module.data,
      },
    ];
  });
  commit.modules.upserts = [...entries, ...commit.modules.upserts];
  commit.modules.order = order;
  if (!commit.root.deletes.includes("modules")) {
    commit.root.deletes.push("modules");
  }
}