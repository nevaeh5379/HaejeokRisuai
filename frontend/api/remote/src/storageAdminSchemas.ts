import { z } from "zod";
import {
  ASSET_STORAGE_TYPES,
  SQL_DATABASE_VENDORS,
  SQL_RUNTIME_STATUSES,
} from "@risuai/protocol/storageConfig.ts";

const storageType = z.enum(ASSET_STORAGE_TYPES);
const dbVendor = z.enum(SQL_DATABASE_VENDORS);
const nullable = <T extends z.ZodTypeAny>(schema: T) =>
  z.union([schema, z.null()]);

export const nodeS3ServerConfigSchema = z.object({
  enabled: z.boolean(),
  storageType,
  endpoint: z.string(),
  bucket: z.string(),
  region: z.string(),
  forcePathStyle: z.boolean(),
  autoCreateBucket: z.boolean(),
  accessKeyId: z.string(),
  hasSecretAccessKey: z.boolean(),
  accessKeyDisplay: z.string(),
  managedByEnvironment: z.boolean(),
  azureServer: z.string(),
  azureDatabase: z.string(),
  azureUser: z.string(),
  azurePort: z.number(),
  hasAzurePassword: z.boolean(),
  azureManagedByEnvironment: z.boolean(),
  s3ManagedByEnvironment: z.boolean(),
});

export const nodeS3ConfigResponseSchema = z.object({
  config: nodeS3ServerConfigSchema,
});

export const nodeS3TestResultSchema = z.object({
  success: z.boolean(),
  bucketExists: z.boolean(),
  message: z.string(),
});

export const nodeS3StatsSchema = z.object({
  storageType,
  bucketName: z.string().optional(),
  endpoint: z.string().optional(),
  totalObjects: z.number(),
  totalSizeBytes: z.number(),
  listSource: z.enum(["catalog", "storage"]).optional(),
});

const errorListResult = {
  total: z.number(),
  errors: z.array(z.string()),
};

export const nodeS3MigrationResultSchema = z.object({
  ...errorListResult,
  migrated: z.number(),
  skipped: z.number(),
});

export const nodeS3RollbackResultSchema = z.object({
  ...errorListResult,
  downloaded: z.number(),
});

export const nodeS3ThumbnailsResultSchema = z.object({
  ...errorListResult,
  created: z.number(),
  skipped: z.number(),
});

export const nodeS3ProgressEventSchema = z.object({
  type: z.literal("progress"),
  current: z.number(),
  total: z.number(),
  migrated: z.number().optional(),
  skipped: z.number().optional(),
  downloaded: z.number().optional(),
  created: z.number().optional(),
  percentage: z.number(),
  currentKey: z.string().optional(),
});

export const nodeStorageSummarySchema = z.object({
  activeType: storageType,
  localFs: nodeS3StatsSchema,
  s3: nullable(nodeS3StatsSchema),
  azuresql: nullable(nodeS3StatsSchema),
  config: nodeS3ServerConfigSchema,
});

export const nodeStorageAssetDetailsSchema = z.object({
  storageType,
  bucketName: z.string().optional(),
  endpoint: z.string().optional(),
  totalObjects: z.number(),
  totalSizeBytes: z.number(),
  assets: z.array(
    z.object({ key: z.string(), size: z.number(), mtime: z.number() }),
  ),
  listSource: z
    .enum(["catalog", "storage", "storage-sync"])
    .optional(),
  catalogEmpty: z.boolean().optional(),
});

export const deletedKeysResultSchema = z.object({ deleted: z.number() });

export const cleanLocalFsResultSchema = z.object({
  deleted: z.number(),
  freedBytes: z.number(),
});

export const resyncAssetCatalogResultSchema = z.object({
  success: z.boolean(),
  count: z.number(),
  source: z.string(),
});

export const sqlVendorConnectionParamsSchema = z.object({
  connectionString: z.string().optional(),
  server: z.string().optional(),
  database: z.string().optional(),
  user: z.string().optional(),
  password: z.string().optional(),
  tnsAlias: z.string().optional(),
  walletPath: z.string().optional(),
  walletPassword: z.string().optional(),
  port: z.union([z.number(), z.string()]).optional(),
  poolMax: z.union([z.number(), z.string()]).optional(),
});

const sqlStorageRuntimeErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  hint: nullable(z.string()).transform((value) => value ?? ""),
  operation: z.string(),
  failedAt: z.string(),
});

export const nodePostgresServerConfigSchema = z.object({
  enabled: z.boolean(),
  configured: z.boolean(),
  managedByEnvironment: z.boolean(),
  vendor: dbVendor,
  connectionDisplay: z.string(),
  poolMax: z.number(),
  revision: nullable(z.number()),
  initialized: z.boolean(),
  runtime: z
    .object({
      status: z.enum(SQL_RUNTIME_STATUSES),
      vendor: dbVendor,
      error: nullable(sqlStorageRuntimeErrorSchema),
      attemptStartedAt: nullable(z.string()),
      readyAt: nullable(z.string()),
    })
    .optional(),
});

export const remoteDatabaseConfigSchema = nodePostgresServerConfigSchema.extend({
  connectionDisplay: z.string().default(""),
  poolMax: z.number().default(10),
  params: sqlVendorConnectionParamsSchema,
  storedVendor: nullable(dbVendor),
});

export const dbConnectionTestResultSchema = z.object({
  success: z.boolean(),
  error: z.string().optional(),
});

export const legacyMigrationResultSchema = z.object({
  success: z.boolean(),
  migrated: z.number(),
  skipped: z.number(),
});

export const restoreRevisionResultSchema = z.object({
  revision: z.number(),
  revisionId: z.number(),
});

const postgresRevisionSchema = z.object({
  id: z.number(),
  storage_revision: nullable(z.number()),
  database_initialized: nullable(z.boolean()),
  scope: z.enum(["database", "cold-storage", "restore"]),
  action: z.string(),
  restored_from_revision: nullable(z.number()),
  created_at: z.string(),
  change_count: z.number(),
});

const postgresTableSummarySchema = z.object({
  tableName: z.string(),
  insertCount: z.number(),
  updateCount: z.number(),
  deleteCount: z.number(),
  totalCount: z.number(),
});

const postgresAuditLogItemSchema = z.object({
  sequence: z.number(),
  revisionId: z.number().optional(),
  tableName: z.string(),
  operation: z.enum(["INSERT", "UPDATE", "DELETE"]),
  beforeRow: nullable(z.record(z.string(), z.json())),
  afterRow: nullable(z.record(z.string(), z.json())),
  recordedAt: z.string(),
});

export const revisionsResponseSchema = z.object({
  revisions: z.array(postgresRevisionSchema),
});

export const revisionDetailsResponseSchema = z.object({
  details: postgresRevisionSchema.extend({
    tableSummaries: z.array(postgresTableSummarySchema),
    auditLogs: z.array(postgresAuditLogItemSchema),
  }),
});

export const revisionDiffResponseSchema = z.object({
  diff: z.object({
    baseRevisionId: z.number(),
    targetRevisionId: z.number(),
    totalChanges: z.number(),
    tables: z.array(
      postgresTableSummarySchema.extend({
        entries: z.array(postgresAuditLogItemSchema),
      }),
    ),
  }),
});

export const restorePreviewResponseSchema = z.object({
  preview: z.object({
    targetRevisionId: z.number(),
    currentRevisionId: z.number(),
    revisionsToRevert: z.number(),
    totalOperations: z.number(),
    restoreInsertCount: z.number(),
    restoreDeleteCount: z.number(),
    restoreUpdateCount: z.number(),
    affectedTables: z.array(
      z.object({
        tableName: z.string(),
        revertedInserts: z.number(),
        revertedUpdates: z.number(),
        revertedDeletes: z.number(),
        totalChanges: z.number(),
      }),
    ),
  }),
});

export const messageSearchResponseSchema = z.object({
  results: z.array(
    z.object({
      storageState: z.enum(["active", "cold"]),
      archiveId: nullable(z.string()),
      characterId: nullable(z.string()),
      characterName: nullable(z.string()),
      chatId: nullable(z.string()),
      chatName: z.string(),
      messageId: z.string(),
      position: z.number(),
      role: z.enum(["user", "char"]),
      sentTime: nullable(z.number()),
      senderName: nullable(z.string()),
      snippet: z.string(),
    }),
  ),
});

export const tokenUsageResponseSchema = z.object({
  usage: z.array(
    z.object({
      model: z.string(),
      messageCount: z.number(),
      totalInputTokens: z.number(),
      totalOutputTokens: z.number(),
    }),
  ),
});

export const botChatStatsResponseSchema = z.object({
  stats: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      avatarKey: z.string().optional(),
      image: z.string().optional(),
      isGroup: z.boolean(),
      totalSessions: z.number(),
      totalMessages: z.number(),
      userMessages: z.number(),
      botMessages: z.number(),
      longestSessionMessages: z.number(),
      lastActiveDate: nullable(z.number()).optional(),
      avgBotMessageLen: z.number().optional(),
      avgUserMessageLen: z.number().optional(),
      avgMessagesPerSession: z.number().optional(),
    }),
  ),
});

export const characterSearchResponseSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      image: nullable(z.string()),
      kind: z.enum(["character", "group"]),
    }),
  ),
});

export const tablesResponseSchema = z.object({
  tables: z.array(z.object({ name: z.string(), rowCount: z.number() })),
});

export const tableDataResponseSchema = z.object({
  data: z.object({
    table: z.string(),
    columns: z.array(
      z.object({
        name: z.string(),
        dataType: z.string(),
        nullable: z.boolean(),
        primaryKey: z.boolean(),
      }),
    ),
    allColumns: z
      .array(
        z.object({
          name: z.string(),
          dataType: z.string(),
          nullable: z.boolean(),
          primaryKey: z.boolean(),
        }),
      )
      .optional(),
    rows: z.array(z.record(z.string(), z.json())),
    offset: z.number(),
    limit: z.number(),
    total: z.number(),
  }),
});

export const nodeBackupFullSyncResultSchema = z.object({
  success: z.boolean().optional(),
  lastFullSyncAt: z.string().optional(),
  settingsCount: z.number().optional(),
  charactersCount: z.number().optional(),
  chatsCount: z.number().optional(),
  messagesCount: z.number().optional(),
  revision: z.number().optional(),
  changed: z
    .object({
      root: z.number().optional(),
      characters: z.number().optional(),
      chats: z.number().optional(),
      messages: z.number().optional(),
    })
    .optional(),
});

export const nodeBackupConfigSchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  vendor: nullable(dbVendor),
  managedByEnvironment: z.boolean(),
  mirroring: z.object({ enabled: z.boolean() }),
  snapshot: z.object({ enabled: z.boolean(), intervalMinutes: z.number() }),
  params: z.record(z.string(), z.json()),
  primaryRevision: nullable(z.number()),
  backupRevision: nullable(z.number()),
  lag: nullable(z.number()),
  backupInitialized: z.boolean(),
  inFlight: z.boolean(),
  lastMirrorAt: nullable(z.string()),
  lastMirrorError: nullable(z.string()),
  lastSnapshotAt: nullable(z.string()),
  lastSnapshotError: nullable(z.string()),
  lastFullSyncAt: nullable(z.string()),
  lastFullSyncError: nullable(z.string()),
});