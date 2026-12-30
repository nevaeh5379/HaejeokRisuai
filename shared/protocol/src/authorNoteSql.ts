import { z } from "zod";
import {
  AuthorNoteError,
  EMPTY_AUTHOR_NOTE_HASH,
  NO_AUTHOR_NOTE,
  hashAuthorNote,
  parseAuthorNoteOperations,
  type AuthorNoteOperation,
  type AuthorNoteRow,
  type AuthorNoteMetadata,
} from "./authorNotes.ts";

export type AuthorNoteSqlBindValue = string | number | boolean;

const authorNoteUpdatedAtSchema = z.union([z.number(), z.string()]);
const authorNoteScriptWriteValueSchema = z.union([
  z.boolean(),
  z.number(),
  z.string(),
]);

const authorNoteMetadataRowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  updated_at: authorNoteUpdatedAtSchema,
});
export type AuthorNoteMetadataRow = z.infer<typeof authorNoteMetadataRowSchema>;

const authorNoteFullRowSchema = authorNoteMetadataRowSchema.extend({
  content: z.string(),
  content_hash: z.string(),
});
export type AuthorNoteFullRow = z.infer<typeof authorNoteFullRowSchema>;

const authorNoteHashRowSchema = authorNoteMetadataRowSchema.extend({
  content_hash: z.string(),
});
export type AuthorNoteHashRow = z.infer<typeof authorNoteHashRowSchema>;

const authorNoteScriptWriteRowSchema = z.strictObject({
  allow_script_write: authorNoteScriptWriteValueSchema,
});
export type AuthorNoteScriptWriteRow = z.infer<
  typeof authorNoteScriptWriteRowSchema
>;

const authorNoteReceiptRowSchema = z.strictObject({
  note_commit_hash: z.string(),
  note_commit_result: z.string(),
});
export type AuthorNoteReceiptRow = z.infer<typeof authorNoteReceiptRowSchema>;

const authorNoteSqliteColumnRowSchema = z.strictObject({ name: z.string() });
export type AuthorNoteSqliteColumnRow = z.infer<
  typeof authorNoteSqliteColumnRowSchema
>;

const authorNoteOracleColumnRowSchema = z.strictObject({
  column_name: z.string(),
});
export type AuthorNoteOracleColumnRow = z.infer<
  typeof authorNoteOracleColumnRowSchema
>;

export interface AuthorNoteSql {
  query(sql: string, bind?: AuthorNoteSqlBindValue[]): Promise<object[]>;
  execute(sql: string, bind?: AuthorNoteSqlBindValue[]): Promise<void>;
  dialect: "sqlite" | "postgres" | "oracle" | "azure";
}
export function authorNoteTables(db: Pick<AuthorNoteSql, "dialect">) {
  if (db.dialect === "postgres") {
    return {
      notes: "system.global_author_notes",
      settings: "system.global_author_note_settings",
    };
  }
  if (db.dialect === "azure") {
    return {
      notes: "[system].[global_author_notes]",
      settings: "[system].[global_author_note_settings]",
    };
  }
  return {
    notes: "global_author_notes",
    settings: "global_author_note_settings",
  };
}

function compareAuthorNotes(a: AuthorNoteMetadata, b: AuthorNoteMetadata) {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}
function metadata(row: AuthorNoteMetadataRow): AuthorNoteMetadata {
  return {
    id: row.id,
    name: row.id === NO_AUTHOR_NOTE ? "" : row.name,
    updatedAt: Number(row.updated_at),
  };
}
export async function listAuthorNotes(
  db: AuthorNoteSql,
): Promise<AuthorNoteMetadata[]> {
  return (
    await db.query(
      `SELECT id, name, updated_at FROM ${authorNoteTables(db).notes} ORDER BY ${db.dialect === "oracle" ? "id" : "name, id"}`,
    )
  )
    .map((row) => metadata(authorNoteMetadataRowSchema.parse(row)))
    .sort(compareAuthorNotes);
}
export async function getAuthorNote(
  db: AuthorNoteSql,
  id: string,
): Promise<AuthorNoteMetadata | null> {
  const row = (
    await db.query(
      `SELECT id, name, updated_at FROM ${authorNoteTables(db).notes} WHERE id = ?`,
      [id],
    )
  ).at(0);
  return row ? metadata(authorNoteMetadataRowSchema.parse(row)) : null;
}
export async function readAuthorNote(
  db: AuthorNoteSql,
  id: string,
): Promise<AuthorNoteRow | null> {
  const row = (
    await db.query(
      `SELECT id, name, content, content_hash, updated_at FROM ${authorNoteTables(db).notes} WHERE id = ?`,
      [id],
    )
  ).at(0);
  if (!row) return null;
  const parsed = authorNoteFullRowSchema.parse(row);
  return {
    ...metadata(parsed),
    content: parsed.content,
    contentHash: parsed.content_hash,
  };
}
export async function allowAuthorNoteScriptWrite(
  db: AuthorNoteSql,
): Promise<boolean> {
  const row = (
    await db.query(
      `SELECT allow_script_write FROM ${authorNoteTables(db).settings} WHERE singleton = 1`,
    )
  ).at(0);
  if (!row) return false;
  const value = authorNoteScriptWriteRowSchema.parse(row).allow_script_write;
  return value === true || Number(value) === 1;
}
export async function exportAuthorNotes(db: AuthorNoteSql) {
  const notes: AuthorNoteRow[] = [];
  for (const entry of await listAuthorNotes(db)) {
    const row = await readAuthorNote(db, entry.id);
    if (!row) throw new AuthorNoteError("missing", entry.id);
    notes.push(row);
  }
  return {
    globalAuthorNotes: notes,
    globalAuthorNoteSettings: {
      allowScriptWrite: await allowAuthorNoteScriptWrite(db),
    },
  };
}
async function insert(db: AuthorNoteSql, row: AuthorNoteRow) {
  const content = db.dialect === "oracle" ? "COALESCE(?, EMPTY_CLOB())" : "?";
  await db.execute(
    `INSERT INTO ${authorNoteTables(db).notes} (id, name, content, content_hash, updated_at) VALUES (?, ${content}, ${content}, ?, ?)`,
    [row.id, row.name, row.content, row.contentHash, row.updatedAt],
  );
}
export async function resetAuthorNotes(db: AuthorNoteSql): Promise<void> {
  const tables = authorNoteTables(db);
  await db.execute(`DELETE FROM ${tables.notes}`);
  await db.execute(`DELETE FROM ${tables.settings}`);
  await insert(db, {
    id: NO_AUTHOR_NOTE,
    name: "",
    content: "",
    contentHash: EMPTY_AUTHOR_NOTE_HASH,
    updatedAt: 0,
  });
  await db.execute(
    `INSERT INTO ${tables.settings} (singleton, allow_script_write, updated_at) VALUES (1, ?, 0)`,
    [db.dialect === "postgres" ? false : 0],
  );
}
type StagedAuthorNote = AuthorNoteMetadata & { contentHash: string };

interface AuthorNoteApplyContext {
  db: AuthorNoteSql;
  tables: ReturnType<typeof authorNoteTables>;
  saved: AuthorNoteRow[];
  staged: Map<string, StagedAuthorNote | null>;
  cleared: boolean;
  scriptWrite: boolean | undefined;
}

async function updateScriptWrite(
  context: AuthorNoteApplyContext,
  value: boolean,
): Promise<void> {
  context.scriptWrite = value;
  await context.db.execute(
    `UPDATE ${context.tables.settings} SET allow_script_write = ?, updated_at = ? WHERE singleton = 1`,
    [
      context.db.dialect === "postgres" ? value : Number(value),
      Date.now(),
    ],
  );
}

async function stageRestoredRow(
  context: AuthorNoteApplyContext,
  row: AuthorNoteRow,
): Promise<void> {
  if (row.id === NO_AUTHOR_NOTE) return;
  const contentHash = await hashAuthorNote(row.content);
  await insert(context.db, { ...row, contentHash });
  context.staged.set(row.id, {
    id: row.id,
    name: row.name,
    updatedAt: row.updatedAt,
    contentHash,
  });
}

async function applyRestore(
  context: AuthorNoteApplyContext,
  op: Extract<AuthorNoteOperation, { type: "restore" }>,
): Promise<void> {
  if (op.clear !== false) {
    await resetAuthorNotes(context.db);
    context.staged.clear();
    context.cleared = true;
  }
  for (const row of op.rows) await stageRestoredRow(context, row);
  if (op.clear !== false) {
    await updateScriptWrite(context, op.allowScriptWrite);
  }
}

async function applyCreate(
  context: AuthorNoteApplyContext,
  op: Extract<AuthorNoteOperation, { type: "create" }>,
): Promise<void> {
  const now = Date.now();
  const row = {
    id: op.id,
    name: op.name,
    content: op.content,
    contentHash: await hashAuthorNote(op.content),
    updatedAt: now,
  };
  await insert(context.db, row);
  context.saved.push(row);
  context.staged.set(row.id, {
    id: row.id,
    name: row.name,
    updatedAt: now,
    contentHash: row.contentHash,
  });
}

async function loadCurrentNote(
  context: AuthorNoteApplyContext,
  id: string,
): Promise<StagedAuthorNote | null> {
  const staged = context.staged.get(id);
  if (staged) return staged;
  if (context.staged.has(id) || context.cleared) return null;
  const row = (
    await context.db.query(
      `SELECT id, name, content_hash, updated_at FROM ${context.tables.notes} WHERE id = ?`,
      [id],
    )
  ).at(0);
  if (!row) return null;
  const parsed = authorNoteHashRowSchema.parse(row);
  return { ...metadata(parsed), contentHash: parsed.content_hash };
}

async function applyRemove(
  context: AuthorNoteApplyContext,
  id: string,
): Promise<void> {
  await context.db.execute(
    `DELETE FROM ${context.tables.notes} WHERE id = ?`,
    [id],
  );
  context.staged.set(id, null);
}

async function applyRename(
  context: AuthorNoteApplyContext,
  op: Extract<AuthorNoteOperation, { type: "rename" }>,
  current: StagedAuthorNote,
): Promise<void> {
  await context.db.execute(
    `UPDATE ${context.tables.notes} SET name = ${context.db.dialect === "oracle" ? "COALESCE(?, EMPTY_CLOB())" : "?"} WHERE id = ?`,
    [op.name, op.id],
  );
  context.staged.set(op.id, { ...current, name: op.name });
}

function assertContentOperation(
  op: Extract<AuthorNoteOperation, { type: "content" }>,
  current: StagedAuthorNote,
  scriptWrite: boolean,
): string | undefined {
  if (op.script && !scriptWrite) {
    throw new AuthorNoteError("script-blocked", op.id);
  }
  if (op.script && op.force) throw new AuthorNoteError("protected", op.id);
  if (op.force) return undefined;
  if (op.expectedHash === null) {
    throw new AuthorNoteError("unread", op.id);
  }
  if (op.expectedHash !== current.contentHash) {
    throw new AuthorNoteError("conflict", op.id);
  }
  return op.expectedHash;
}

async function applyContent(
  context: AuthorNoteApplyContext,
  op: Extract<AuthorNoteOperation, { type: "content" }>,
  current: StagedAuthorNote,
): Promise<void> {
  const now = Date.now();
  const scriptWrite =
    context.scriptWrite ?? (await allowAuthorNoteScriptWrite(context.db));
  const expectedHash = assertContentOperation(op, current, scriptWrite);
  const hash = await hashAuthorNote(op.content);
  const content =
    context.db.dialect === "oracle" ? "COALESCE(?, EMPTY_CLOB())" : "?";
  await context.db.execute(
    `UPDATE ${context.tables.notes} SET content = ${content}, content_hash = ?, updated_at = ? WHERE id = ?${expectedHash === undefined ? "" : " AND content_hash = ?"}`,
    [
      op.content,
      hash,
      now,
      op.id,
      ...(expectedHash === undefined ? [] : [expectedHash]),
    ],
  );
  context.saved.push({
    ...current,
    content: op.content,
    contentHash: hash,
    updatedAt: now,
  });
  context.staged.set(op.id, { ...current, contentHash: hash, updatedAt: now });
}

async function applyMutation(
  context: AuthorNoteApplyContext,
  op: Exclude<AuthorNoteOperation, { type: "restore" | "settings" | "create" }>,
): Promise<void> {
  const current = await loadCurrentNote(context, op.id);
  if (!current) throw new AuthorNoteError("missing", op.id);
  if (op.type === "remove") await applyRemove(context, op.id);
  else if (op.type === "rename") await applyRename(context, op, current);
  else await applyContent(context, op, current);
}

/** Called under the backend's revision lock; native SQLite queues the returned SQL in the same guarded transaction. */
export async function applyAuthorNotes(
  db: AuthorNoteSql,
  raw?: AuthorNoteOperation[],
): Promise<AuthorNoteRow[]> {
  const operations = parseAuthorNoteOperations(raw) ?? [];
  const context: AuthorNoteApplyContext = {
    db,
    tables: authorNoteTables(db),
    saved: [],
    staged: new Map(),
    cleared: false,
    scriptWrite: undefined,
  };
  for (const op of operations) {
    if (op.type === "restore") await applyRestore(context, op);
    else if (op.type === "settings") {
      await updateScriptWrite(context, op.allowScriptWrite);
    } else if (op.type === "create") await applyCreate(context, op);
    else await applyMutation(context, op);
  }
  return context.saved;
}

interface NoteCommit {
  idempotencyKey?: string;
  authorNotes?: AuthorNoteOperation[];
}
function revisionTable(db: AuthorNoteSql) {
  if (db.dialect === "postgres") return "system.revisions";
  if (db.dialect === "azure") return "[system].[revisions]";
  return "system_revisions";
}

const noteReceiptSchema = z.strictObject({
  revision: z.number(),
  authorNotes: z
    .array(
      z.strictObject({
        id: z.string(),
        contentHash: z.string(),
        updatedAt: z.number(),
      }),
    )
    .optional(),
});
export type NoteReceipt = z.infer<typeof noteReceiptSchema>;
const RECEIPT_COLUMNS = [
  "note_commit_key",
  "note_commit_hash",
  "note_commit_result",
] as const;

async function ensureSqliteReceipts(db: AuthorNoteSql, table: string) {
  const columns = (await db.query(`PRAGMA table_info(${table})`)).map(
    (column) => authorNoteSqliteColumnRowSchema.parse(column),
  );
  for (const name of RECEIPT_COLUMNS) {
    if (!columns.some((column) => column.name === name)) {
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT`);
    }
  }
}

async function ensurePostgresReceipts(db: AuthorNoteSql, table: string) {
  for (const name of RECEIPT_COLUMNS) {
    await db.execute(
      `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${name} TEXT`,
    );
  }
}

async function ensureAzureReceipts(db: AuthorNoteSql, table: string) {
  for (const name of RECEIPT_COLUMNS) {
    await db.execute(
      `IF COL_LENGTH('system.revisions', '${name}') IS NULL ALTER TABLE ${table} ADD ${name} NVARCHAR(MAX)`,
    );
  }
}

async function ensureOracleReceipts(db: AuthorNoteSql, table: string) {
  const columns = (
    await db.query(
      "SELECT column_name FROM user_tab_columns WHERE table_name = 'SYSTEM_REVISIONS'",
    )
  ).map((column) => authorNoteOracleColumnRowSchema.parse(column));
  for (const [name, type] of [
    ["note_commit_key", "VARCHAR2(128)"],
    ["note_commit_hash", "VARCHAR2(64)"],
    ["note_commit_result", "CLOB"],
  ]) {
    if (
      !columns.some(
        (column) => column.column_name.toLowerCase() === name,
      )
    ) {
      await db.execute(`ALTER TABLE ${table} ADD (${name} ${type})`);
    }
  }
}

/** Additive upgrade of the existing revision ledger, without another domain table. */
export async function ensureAuthorNoteReceipts(
  db: AuthorNoteSql,
): Promise<void> {
  const table = revisionTable(db);
  if (db.dialect === "sqlite") await ensureSqliteReceipts(db, table);
  else if (db.dialect === "postgres") {
    await ensurePostgresReceipts(db, table);
  } else if (db.dialect === "azure") await ensureAzureReceipts(db, table);
  else await ensureOracleReceipts(db, table);
}
export async function readAuthorNoteReceipt(
  db: AuthorNoteSql,
  commit: NoteCommit,
): Promise<NoteReceipt | null> {
  if (!commit.authorNotes?.length || !commit.idempotencyKey) return null;
  const row = (
    await db.query(
      `SELECT note_commit_hash, note_commit_result FROM ${revisionTable(db)} WHERE note_commit_key = ?`,
      [commit.idempotencyKey],
    )
  ).at(0);
  if (!row) return null;
  const receiptRow = authorNoteReceiptRowSchema.parse(row);
  if (
    receiptRow.note_commit_hash !==
    (await hashAuthorNote(
      JSON.stringify(parseAuthorNoteOperations(commit.authorNotes)),
    ))
  ) {
    throw new Error(
      "Author note idempotency key reused with different operations",
    );
  }
  const parsed = noteReceiptSchema.safeParse(
    JSON.parse(receiptRow.note_commit_result),
  );
  if (!parsed.success) throw new Error("Invalid author note receipt");
  return parsed.data;
}
export async function writeAuthorNoteReceipt(
  db: AuthorNoteSql,
  commit: NoteCommit,
  result: NoteReceipt,
): Promise<void> {
  if (!commit.authorNotes?.length || !commit.idempotencyKey) return;
  await db.execute(
    `UPDATE ${revisionTable(db)} SET note_commit_key = ?, note_commit_hash = ?, note_commit_result = ? WHERE storage_revision = ? AND scope = 'database'`,
    [
      commit.idempotencyKey,
      await hashAuthorNote(
        JSON.stringify(parseAuthorNoteOperations(commit.authorNotes)),
      ),
      JSON.stringify(result),
      result.revision,
    ],
  );
}
