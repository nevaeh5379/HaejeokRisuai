import type { Logger } from "@logtape/logtape";
import type { Kysely, Transaction } from "kysely";
import {
  AuthorNote,
  type AuthorNoteFields,
  type AuthorNoteUpdate,
} from "../../../shared/protocol/domain/authorNote.ts";
import { AuthorNoteError } from "../../../shared/protocol/src/authorNotes.ts";
import type {
  GlobalAuthorNoteSettingsTable,
  GlobalAuthorNotesTable,
} from "../../../shared/protocol/tables/system.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorage.ts";
import { PostgresPayloadError } from "../storageErrors.ts";
import * as authorNoteUtils from "../utils/authorNote.ts";
import {
  insertNotes,
  type CreateRows,
  type WriteTables,
} from "../writes/records.ts";

/**
 * Minimal table subset required by {@link CommonAuthorNoteStorage}.
 * {@link CommonAuthorNoteStorage}가 요구하는 최소 테이블 집합.
 */
export interface AuthorNoteTables {
  "system.global_author_notes": GlobalAuthorNotesTable;
  "system.global_author_note_settings": GlobalAuthorNoteSettingsTable;
}

/**
 * Driver-supplied dependencies backing {@link CommonAuthorNoteStorage}.
 * {@link CommonAuthorNoteStorage}를 지원하는 드라이버별 의존성 집합.
 */
export interface AuthorNoteDomainOps<DB> {
  db: Kysely<DB>;
  log: Logger;
  newId(): string;
  pickTables(db: Kysely<DB>): Kysely<AuthorNoteTables>;
  pickTrxTables(trx: Transaction<DB>): Transaction<AuthorNoteTables>;
  pickWriteTables(trx: Transaction<DB>): Transaction<WriteTables>;
  writeBatch(
    action: string,
    run: (trx: Transaction<DB>) => Promise<void>,
  ): Promise<void>;
}

type AuthorNoteDomain = ISqlStorage["authorNote"];

/**
 * Shared `ISqlStorage["authorNote"]` domain implementation reused by PostgreSQL and SQLite drivers.
 * PostgreSQL과 SQLite 드라이버가 공용으로 사용하는 `ISqlStorage["authorNote"]` 도메인 구현체.
 */
export class CommonAuthorNoteStorage<DB> implements AuthorNoteDomain {
  private readonly ops: AuthorNoteDomainOps<DB>;

  constructor(ops: AuthorNoteDomainOps<DB>) {
    this.ops = ops;
  }

  /**
   * Creates a handle without querying or checking existence.
   * 조회나 존재 확인 없이 핸들을 생성한다.
   */
  ref(id: string): AuthorNote {
    return new AuthorNote(
      id,
      () => this.read(id),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence and returns a handle; rejects with `AuthorNoteError("missing")`.
   * 존재를 확인해 핸들을 반환한다. 없으면 `AuthorNoteError("missing")`으로 거부한다.
   */
  async load(id: string): Promise<AuthorNote> {
    const startedAt = Date.now();
    this.ops.log.debug("authorNote.load start", { id });
    const row = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("system.global_author_notes")
      .select("id")
      .where("id", "=", id)
      .executeTakeFirst();

    if (!row) {
      throw new AuthorNoteError("missing", id);
    }

    this.ops.log.debug("authorNote.load done", {
      id,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }

  /**
   * Reads all note fields, including content.
   * 본문을 포함한 모든 노트 필드를 읽는다.
   */
  async read(id: string): Promise<AuthorNoteFields> {
    const startedAt = Date.now();
    this.ops.log.debug("authorNote.read start", { id });
    const row = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("system.global_author_notes")
      .select(["id", "name", "content", "updated_at"])
      .where("id", "=", id)
      .executeTakeFirst();

    if (!row) {
      throw new AuthorNoteError("missing", id);
    }

    const fields = authorNoteUtils.toAuthorNoteFields(row);
    this.ops.log.debug("authorNote.read done", {
      id,
      name: fields.name,
      contentLength: fields.content.length,
      ms: Date.now() - startedAt,
    });
    return fields;
  }

  /**
   * Atomically patches the note; unspecified fields are preserved.
   * 노트를 원자적으로 부분 수정하며, 지정하지 않은 필드는 유지한다.
   */
  async update(id: string, patch: AuthorNoteUpdate): Promise<void> {
    const startedAt = Date.now();
    this.ops.log.debug("authorNote.update start", {
      id,
      patchKeys: Object.keys(patch),
      contentLength: patch.content?.length ?? null,
    });
    authorNoteUtils.assertMutableAuthorNoteId(id);
    if (patch.id !== undefined && patch.id !== id) {
      throw new Error("Author note ID mismatch");
    }
    if (!authorNoteUtils.validateUpdatePatch(patch)) {
      this.ops.log.debug("authorNote.update skipped: empty patch", { id });
      return;
    }

    const contentHash =
      patch.content !== undefined
        ? await authorNoteUtils.computeContentHash(patch.content)
        : undefined;

    await this.ops.writeBatch("authorNote:update", async (trx) => {
      const picked = this.ops.pickTrxTables(trx);
      const existing = await picked
        .selectFrom("system.global_author_notes")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst();

      if (!existing) {
        throw new AuthorNoteError("missing", id);
      }

      const updates: {
        name?: string;
        content?: string;
        content_hash?: string;
        updated_at: number;
      } = {
        updated_at: patch.updatedAt ?? Date.now(),
      };
      if (patch.name !== undefined) updates.name = patch.name;
      if (patch.content !== undefined && contentHash !== undefined) {
        updates.content = patch.content;
        updates.content_hash = contentHash;
      }

      await picked
        .updateTable("system.global_author_notes")
        .set(updates)
        .where("id", "=", id)
        .execute();
    });
    this.ops.log.debug("authorNote.update done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Creates a new author note.
   * 새 작가 노트를 생성한다.
   */
  async create(
    name: string,
    initial?: AuthorNoteUpdate | string,
  ): Promise<AuthorNote> {
    const fields = typeof initial === "string" ? { content: initial } : initial;
    const id = fields?.id ?? this.ops.newId();
    await this.createMany([{ ...fields, name, id }]);
    return this.ref(id);
  }

  /** Creates records under a single revision. 단일 리비전에서 레코드를 일괄 생성한다. */
  async createMany(rows: CreateRows<"authorNote">): Promise<void> {
    if (rows.length === 0) return;
    await this.ops.writeBatch("authorNote:create", async (trx) => {
      for (const row of rows) {
        if (row.id !== undefined) {
          authorNoteUtils.assertMutableAuthorNoteId(row.id);
        }
        authorNoteUtils.validateCreateInput(row.name, row.content ?? "");
      }
      await insertNotes(
        this.ops.pickWriteTables(trx),
        rows,
        authorNoteUtils.computeContentHash,
      );
    });
  }

  /**
   * Deletes an author note by ID.
   * ID로 작가 노트를 삭제한다.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    this.ops.log.debug("authorNote.delete start", { id });
    authorNoteUtils.assertMutableAuthorNoteId(id);

    await this.ops.writeBatch("authorNote:delete", async (trx) => {
      const picked = this.ops.pickTrxTables(trx);
      const existing = await picked
        .selectFrom("system.global_author_notes")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst();

      if (!existing) {
        throw new AuthorNoteError("missing", id);
      }

      await picked
        .deleteFrom("system.global_author_notes")
        .where("id", "=", id)
        .execute();
    });
    this.ops.log.debug("authorNote.delete done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Returns the total number of author notes.
   * 전체 작가 노트 수를 반환한다.
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    this.ops.log.debug("authorNote.count start");
    const result = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("system.global_author_notes")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .executeTakeFirstOrThrow();
    const count = Number(result.count);
    this.ops.log.debug("authorNote.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Lists a bounded range ordered by name then ID without loading content.
   * 본문을 로드하지 않고 이름·ID 순으로 정렬된 범위를 조회한다.
   */
  async list<K extends "name" | "updatedAt" = never>(
    options: { offset: number; limit: number },
    ...keys: K[]
  ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> {
    const startedAt = Date.now();
    this.ops.log.debug("authorNote.list start", {
      offset: options.offset,
      limit: options.limit,
      keys,
    });
    const { offset, limit } = authorNoteUtils.validateListPagination(options);
    const selection = authorNoteUtils.validateListKeys(keys);
    if (limit === 0) {
      this.ops.log.debug("authorNote.list done", {
        count: 0,
        ms: Date.now() - startedAt,
      });
      return [];
    }

    const columns: ("id" | "name" | "updated_at")[] = ["id"];
    if (selection.includeName) columns.push("name");
    if (selection.includeUpdatedAt) columns.push("updated_at");

    const rows = await this.ops
      .pickTables(this.ops.db)
      .selectFrom("system.global_author_notes")
      .select(columns)
      .orderBy("name", "asc")
      .orderBy("id", "asc")
      .offset(offset)
      .limit(limit)
      .execute();

    const items = rows.map((row) =>
      authorNoteUtils.toAuthorNoteListItem<K>(row, selection),
    );
    this.ops.log.debug("authorNote.list done", {
      count: items.length,
      ms: Date.now() - startedAt,
    });
    return items;
  }

  readonly scriptWrite = {
    /**
     * Gets script write permission for author notes.
     * 작가 노트의 스크립트 쓰기 권한을 조회한다.
     */
    get: async (): Promise<boolean> => {
      const startedAt = Date.now();
      this.ops.log.debug("authorNote.scriptWrite.get start");
      const row = await this.ops
        .pickTables(this.ops.db)
        .selectFrom("system.global_author_note_settings")
        .select("allow_script_write")
        .where("singleton", "=", 1)
        .executeTakeFirst();
      const allowed = row?.allow_script_write === true;
      this.ops.log.debug("authorNote.scriptWrite.get done", {
        allowed,
        ms: Date.now() - startedAt,
      });
      return allowed;
    },

    /**
     * Sets script write permission for author notes.
     * 작가 노트의 스크립트 쓰기 권한을 설정한다.
     */
    set: async (enabled: boolean): Promise<void> => {
      const startedAt = Date.now();
      this.ops.log.debug("authorNote.scriptWrite.set start", { enabled });
      if (typeof enabled !== "boolean") {
        throw new PostgresPayloadError("enabled must be a boolean");
      }

      const updatedAt = Date.now();
      await this.ops.writeBatch("authorNote:scriptWrite", async (trx) => {
        await this.ops
          .pickTrxTables(trx)
          .insertInto("system.global_author_note_settings")
          .values({
            singleton: 1,
            allow_script_write: enabled,
            updated_at: updatedAt,
          })
          .onConflict((oc) =>
            oc.column("singleton").doUpdateSet({
              allow_script_write: enabled,
              updated_at: updatedAt,
            }),
          )
          .execute();
      });
      this.ops.log.debug("authorNote.scriptWrite.set done", {
        enabled,
        ms: Date.now() - startedAt,
      });
    },
  };
}
