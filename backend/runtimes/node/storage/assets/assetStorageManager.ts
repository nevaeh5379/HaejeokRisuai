import fs from "node:fs";
import * as path from "path";
import { z } from "zod";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import type { JsonObject } from "../../../../../shared/protocol/json.ts";
import { errorMessage } from "./assetErrorInfo.ts";
import { keyToHex } from "./assetKeyPaths.ts";
import { LocalFsStorage } from "./assetLocalFsStorage.ts";
import { S3AssetStorage } from "./assetS3Storage.ts";
import { AzureSqlAssetStorage } from "./assetAzureStorage.ts";
import { parseIntegerSetting } from "./assetAzureSchema.ts";
import type {
  ThumbnailBackfillResult,
  ThumbnailProgressSink,
} from "./assetMigration.ts";
import type {
  ActiveAssetConfig,
  AssetConfigUpdate,
  AssetDetailsReport,
  AssetStorageStats,
  AssetWriteStreamHandle,
  StreamWriteOptions,
} from "./assetStorageTypes.ts";

/** Stored S3 config file shape. 저장된 S3 설정 파일 형태. */
interface StoredS3Config {
  enabled: boolean;
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  forcePathStyle: boolean;
  autoCreateBucket: boolean;
}

/** Stored S3 config with its environment-management flag. 환경 관리 플래그가 포함된 저장된 S3 설정. */
export interface ManagedS3Config extends StoredS3Config {
  managedByEnvironment: boolean;
}

/** Stored Azure SQL config file shape. 저장된 Azure SQL 설정 파일 형태. */
interface StoredAzureConfig {
  enabled: boolean;
  server: string;
  database: string;
  user: string;
  password: string;
  port: number;
  poolMax: number;
}

/** Stored Azure config with its environment-management flag. 환경 관리 플래그가 포함된 저장된 Azure 설정. */
export interface ManagedAzureConfig extends StoredAzureConfig {
  managedByEnvironment: boolean;
}

/** Config payload accepted by the savers. 저장기가 수신하는 설정 페이로드. */
interface StoredConfigInput {
  enabled?: unknown;
  endpoint?: unknown;
  bucket?: unknown;
  accessKeyId?: unknown;
  secretAccessKey?: unknown;
  region?: unknown;
  forcePathStyle?: unknown;
  autoCreateBucket?: unknown;
  server?: unknown;
  database?: unknown;
  user?: unknown;
  password?: unknown;
  port?: unknown;
  poolMax?: unknown;
}

/** Public config view returned to clients. 클라이언트에 반환되는 공개 설정 뷰. */
export interface PublicAssetConfig {
  enabled: boolean;
  storageType: string;
  managedByEnvironment: boolean;
  endpoint: string;
  bucket: string;
  region: string;
  forcePathStyle: boolean;
  autoCreateBucket: boolean;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  accessKeyDisplay: string;
  azureServer: string;
  azureDatabase: string;
  azureUser: string;
  azurePort: number;
  hasAzurePassword: boolean;
  azureManagedByEnvironment: boolean;
  s3ManagedByEnvironment: boolean;
}

/** Aggregated storage summary across backends. 백엔드 전체의 집계 저장소 요약. */
export interface AssetSummaryReport {
  activeType: string;
  localFs: AssetStorageStats;
  s3: AssetStorageStats | null;
  azuresql: AssetStorageStats | null;
  config: PublicAssetConfig;
}

/** Reads an environment variable chain and returns the first truthy value. 환경 변수 체인을 읽어 첫 번째 참인 값을 반환한다. */
function firstEnvValue(...keys: string[]): string {
  for (const key of keys) {
    const value = process.env[key];
    if (value) return value;
  }
  return "";
}

/** Reads a config value as text, defaulting to the empty string. 설정 값을 텍스트로 읽으며 기본값은 빈 문자열이다. */
function textOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Trims an optional text field, keeping the fallback otherwise. 선택적 텍스트 필드를 자르고 그 외에는 폴백을 유지한다. */
function trimOrKeep(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value.trim() : fallback;
}

/** Raw stored S3 config file schema. 저장된 원시 S3 설정 파일 스키마. */
const storedS3ConfigRawSchema = z.object({
  enabled: z.unknown().optional(),
  endpoint: z.unknown().optional(),
  bucket: z.unknown().optional(),
  accessKeyId: z.unknown().optional(),
  secretAccessKey: z.unknown().optional(),
  region: z.unknown().optional(),
  forcePathStyle: z.unknown().optional(),
  autoCreateBucket: z.unknown().optional(),
});

/** Raw stored Azure SQL config file schema. 저장된 원시 Azure SQL 설정 파일 스키마. */
const storedAzureConfigRawSchema = z.object({
  enabled: z.unknown().optional(),
  server: z.unknown().optional(),
  database: z.unknown().optional(),
  user: z.unknown().optional(),
  password: z.unknown().optional(),
  port: z.unknown().optional(),
  poolMax: z.unknown().optional(),
});

/** Reads a string field value with a fallback. 폴백과 함께 문자열 필드 값을 읽는다. */
function stringOrDefault(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** Reads a boolean field value with a fallback. 폴백과 함께 불리언 필드 값을 읽는다. */
function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Reads a finite numeric field value with a fallback. 폴백과 함께 유한한 수치 필드 값을 읽는다. */
function numberOrDefault(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Builds the default stored S3 config. 기본 저장 S3 설정을 생성한다. */
function defaultStoredS3Config(): StoredS3Config {
  return {
    enabled: false,
    endpoint: "",
    bucket: "risuai-assets",
    accessKeyId: "",
    secretAccessKey: "",
    region: "us-east-1",
    forcePathStyle: true,
    autoCreateBucket: true,
  };
}

/** Builds the default stored Azure config. 기본 저장 Azure 설정을 생성한다. */
function defaultStoredAzureConfig(): StoredAzureConfig {
  return {
    enabled: false,
    server: "",
    database: "",
    user: "",
    password: "",
    port: 1433,
    poolMax: 10,
  };
}

/** Merges parsed S3 config fields over defaults. 파싱된 S3 설정 필드를 기본값 위에 병합한다. */
function mergeStoredS3Config(
  defaults: StoredS3Config,
  parsed: JsonObject | null,
): StoredS3Config {
  const raw = storedS3ConfigRawSchema.safeParse(parsed);
  if (!raw.success) return defaults;
  return {
    enabled: booleanOrDefault(raw.data.enabled, defaults.enabled),
    endpoint: stringOrDefault(raw.data.endpoint, defaults.endpoint),
    bucket: stringOrDefault(raw.data.bucket, defaults.bucket),
    accessKeyId: stringOrDefault(raw.data.accessKeyId, defaults.accessKeyId),
    secretAccessKey: stringOrDefault(
      raw.data.secretAccessKey,
      defaults.secretAccessKey,
    ),
    region: stringOrDefault(raw.data.region, defaults.region),
    forcePathStyle: booleanOrDefault(
      raw.data.forcePathStyle,
      defaults.forcePathStyle,
    ),
    autoCreateBucket: booleanOrDefault(
      raw.data.autoCreateBucket,
      defaults.autoCreateBucket,
    ),
  };
}

/** Merges parsed Azure config fields over defaults. 파싱된 Azure 설정 필드를 기본값 위에 병합한다. */
function mergeStoredAzureConfig(
  defaults: StoredAzureConfig,
  parsed: JsonObject | null,
): StoredAzureConfig {
  const raw = storedAzureConfigRawSchema.safeParse(parsed);
  if (!raw.success) return defaults;
  return {
    enabled: booleanOrDefault(raw.data.enabled, defaults.enabled),
    server: stringOrDefault(raw.data.server, defaults.server),
    database: stringOrDefault(raw.data.database, defaults.database),
    user: stringOrDefault(raw.data.user, defaults.user),
    password: stringOrDefault(raw.data.password, defaults.password),
    port: numberOrDefault(raw.data.port, defaults.port),
    poolMax: numberOrDefault(raw.data.poolMax, defaults.poolMax),
  };
}

/** Asset storage manager facade over the fs, S3, and Azure SQL backends. fs, S3, Azure SQL 백엔드 위의 자산 저장소 관리 파사드. */
export class AssetStorageManager {
  /** Storage root directory passed by the service layer. 서비스 계층이 전달하는 저장소 루트 디렉터리. */
  savePath: string;

  /** Path of the persisted S3 config file. 저장된 S3 설정 파일 경로. */
  s3ConfigFile: string;

  /** Path of the persisted Azure SQL config file. 저장된 Azure SQL 설정 파일 경로. */
  azureConfigFile: string;

  /** Whether S3 config comes from environment variables. S3 설정의 환경 변수 관리 여부. */
  s3ManagedByEnvironment: boolean;

  /** Whether Azure config comes from environment variables. Azure 설정의 환경 변수 관리 여부. */
  azureManagedByEnvironment: boolean;

  /** Whether any backend is environment managed. 백엔드 중 환경 관리 여부. */
  managedByEnvironment: boolean;

  /** Always-available local filesystem backend. 항상 사용 가능한 로컬 파일시스템 백엔드. */
  localFs: LocalFsStorage;

  /** Initialized S3 backend, when active. 활성 시 초기화된 S3 백엔드. */
  s3Storage: S3AssetStorage | null = null;

  /** Initialized Azure SQL backend, when active. 활성 시 초기화된 Azure SQL 백엔드. */
  azureSqlStorage: AzureSqlAssetStorage | null = null;

  /** Currently active backend. 현재 활성 백엔드. */
  activeStorage: LocalFsStorage | S3AssetStorage | AzureSqlAssetStorage;

  /** Resolved S3 config. 해석된 S3 설정. */
  s3Config: ManagedS3Config;

  /** Resolved Azure SQL config. 해석된 Azure SQL 설정. */
  azureConfig: ManagedAzureConfig;

  /** Active backend selection. 활성 백엔드 선택. */
  config: ActiveAssetConfig;

  /** Creates the manager and resolves both stored configs. 관리자를 생성하고 두 저장 설정을 해석한다. */
  constructor(savePath: string) {
    this.savePath = savePath;
    this.s3ConfigFile = path.join(savePath, "__s3_config.json");
    this.azureConfigFile = path.join(savePath, "__azure_asset_config.json");
    this.s3ManagedByEnvironment = Boolean(
      process.env.RISU_S3_ENDPOINT ||
      process.env.S3_ENDPOINT ||
      process.env.RISU_S3_BUCKET ||
      process.env.S3_BUCKET,
    );
    this.azureManagedByEnvironment = Boolean(
      process.env.AZURE_ASSET_HOST || process.env.AZURE_ASSET_DATABASE,
    );
    this.managedByEnvironment =
      this.s3ManagedByEnvironment || this.azureManagedByEnvironment;

    this.localFs = new LocalFsStorage(savePath);
    this.s3Storage = null;
    this.azureSqlStorage = null;
    this.activeStorage = this.localFs;

    // Load both configs and pick the active backend.
    // 두 설정을 로드하고 활성 백엔드를 선택한다.
    this.s3Config = this.loadS3Config();
    this.azureConfig = this.loadAzureConfig();
    this.config = this._selectActiveConfig();
  }

  /** Reads and parses a JSON config file with a logging prefix. 로그 접두사와 함께 JSON 설정 파일을 읽고 파싱한다. */
  readJsonConfigFile(filePath: string, logPrefix: string): JsonObject | null {
    try {
      const text = fs.readFileSync(filePath, "utf8");
      const parsed: unknown = JSON.parse(text);
      return parseJsonObject(parsed);
    } catch (err: unknown) {
      console.warn(
        `${logPrefix} Could not parse ${filePath}: ${errorMessage(err)}`,
      );
      return null;
    }
  }

  /** Applies the bootstrap environment config when no file exists. 파일이 없을 때 부트스트랩 환경 설정을 적용한다. */
  bootstrapS3Config(defaults: StoredS3Config): StoredS3Config {
    const endpoint = process.env.RISU_S3_BOOTSTRAP_ENDPOINT;
    if (this.s3ManagedByEnvironment || !endpoint) return defaults;
    const stored: StoredS3Config = {
      enabled: true,
      endpoint,
      bucket: process.env.RISU_S3_BOOTSTRAP_BUCKET || "risuai-assets",
      accessKeyId: process.env.RISU_S3_BOOTSTRAP_KEY || "rustfsadmin",
      secretAccessKey:
        process.env.RISU_S3_BOOTSTRAP_SECRET || "rustfsadmin",
      region: "us-east-1",
      forcePathStyle: true,
      autoCreateBucket: true,
    };
    this.saveS3Config(stored);
    return stored;
  }

  /** Loads the stored S3 config, bootstrapping when appropriate. 필요 시 부트스트랩하며 저장된 S3 설정을 로드한다. */
  readStoredS3Config(): StoredS3Config {
    const defaults = defaultStoredS3Config();
    if (!fs.existsSync(this.s3ConfigFile)) {
      return this.bootstrapS3Config(defaults);
    }
    return mergeStoredS3Config(
      defaults,
      this.readJsonConfigFile(this.s3ConfigFile, "[S3 Storage]"),
    );
  }

  /** Builds the environment-managed S3 config. 환경 관리 S3 설정을 생성한다. */
  buildEnvManagedS3Config(): ManagedS3Config {
    const envEndpoint = firstEnvValue("RISU_S3_ENDPOINT", "S3_ENDPOINT");
    const envEnabled =
      process.env.RISU_STORAGE_TYPE === "s3" ||
      process.env.RISU_S3_ENABLED === "true" ||
      Boolean(envEndpoint);
    return {
      enabled: envEnabled,
      endpoint: envEndpoint,
      bucket:
        process.env.RISU_S3_BUCKET || process.env.S3_BUCKET || "risuai-assets",
      accessKeyId: firstEnvValue(
        "RISU_S3_ACCESS_KEY_ID",
        "AWS_ACCESS_KEY_ID",
        "S3_ACCESS_KEY_ID",
        "RUSTFS_ACCESS_KEY",
      ),
      secretAccessKey: firstEnvValue(
        "RISU_S3_SECRET_ACCESS_KEY",
        "AWS_SECRET_ACCESS_KEY",
        "S3_SECRET_ACCESS_KEY",
        "RUSTFS_SECRET_KEY",
      ),
      region:
        firstEnvValue("RISU_S3_REGION", "AWS_REGION", "S3_REGION") ||
        "us-east-1",
      forcePathStyle: process.env.RISU_S3_FORCE_PATH_STYLE !== "false",
      autoCreateBucket: process.env.RISU_S3_AUTO_CREATE_BUCKET !== "false",
      managedByEnvironment: true,
    };
  }

  /** Loads the effective S3 config for the manager. 관리자의 유효한 S3 설정을 로드한다. */
  loadS3Config(): ManagedS3Config {
    const stored = this.readStoredS3Config();
    if (this.s3ManagedByEnvironment) return this.buildEnvManagedS3Config();
    return { ...stored, managedByEnvironment: false };
  }

  /** Loads the stored Azure config from its config file. 설정 파일에서 저장된 Azure 설정을 로드한다. */
  readStoredAzureConfig(): StoredAzureConfig {
    const defaults = defaultStoredAzureConfig();
    if (!fs.existsSync(this.azureConfigFile)) return defaults;
    return mergeStoredAzureConfig(
      defaults,
      this.readJsonConfigFile(this.azureConfigFile, "[AzureSql Storage]"),
    );
  }

  /** Builds the environment-managed Azure SQL config. 환경 관리 Azure SQL 설정을 생성한다. */
  buildEnvManagedAzureConfig(): ManagedAzureConfig {
    const envServer = process.env.AZURE_ASSET_HOST || "";
    const envEnabled =
      process.env.RISU_STORAGE_TYPE === "azuresql" ||
      process.env.AZURE_ASSET_ENABLED === "true" ||
      Boolean(envServer);
    return {
      enabled: envEnabled,
      server: envServer,
      database: process.env.AZURE_ASSET_DATABASE || "",
      user: process.env.AZURE_ASSET_USERNAME || "",
      password: process.env.AZURE_ASSET_PASSWORD || "",
      port: Number.parseInt(process.env.AZURE_ASSET_PORT || "1433", 10),
      poolMax: Number.parseInt(process.env.AZURE_ASSET_POOL_MAX || "10", 10),
      managedByEnvironment: true,
    };
  }

  /** Loads the effective Azure SQL config for the manager. 관리자의 유효한 Azure SQL 설정을 로드한다. */
  loadAzureConfig(): ManagedAzureConfig {
    const stored = this.readStoredAzureConfig();
    if (this.azureManagedByEnvironment) {
      return this.buildEnvManagedAzureConfig();
    }
    return { ...stored, managedByEnvironment: false };
  }

  /** Builds the fs-only config selection. fs 전용 설정 선택을 생성한다. */
  fsConfigSelection(): ActiveAssetConfig {
    return {
      enabled: false,
      storageType: "fs",
      managedByEnvironment: this.managedByEnvironment,
    };
  }

  /** Selects an explicitly requested remote backend config, if enabled. 명시적으로 요청된 원격 백엔드 설정이 활성 상태이면 선택한다. */
  selectExplicitRemoteConfig(
    explicit: string | undefined,
  ): ActiveAssetConfig | null {
    if (explicit === "azuresql" && this.azureConfig.enabled) {
      return { ...this.azureConfig, storageType: "azuresql" };
    }
    if (explicit === "s3" && this.s3Config.enabled) {
      return { ...this.s3Config, storageType: "s3" };
    }
    return null;
  }

  /** Selects the remote config whose managed-by-env flag is set. 환경 관리 플래그가 설정된 원격 설정을 선택한다. */
  selectEnvManagedRemoteConfig(): ActiveAssetConfig | null {
    // No explicit type: prefer whichever managed-by-env flag is set,
    // then fall back to the stored configs.
    // 명시적 타입이 없으면 환경 관리 플래그를 우선하고 저장 설정으로 폴백한다.
    if (this.azureManagedByEnvironment && this.azureConfig.enabled) {
      return { ...this.azureConfig, storageType: "azuresql" };
    }
    if (this.s3ManagedByEnvironment && this.s3Config.enabled) {
      return { ...this.s3Config, storageType: "s3" };
    }
    return null;
  }

  /** Selects the remote config enabled on disk. 디스크에서 활성화된 원격 설정을 선택한다. */
  selectStoredRemoteConfig(): ActiveAssetConfig | null {
    if (this.azureConfig.enabled) {
      return { ...this.azureConfig, storageType: "azuresql" };
    }
    if (this.s3Config.enabled) return { ...this.s3Config, storageType: "s3" };
    return null;
  }

  /** Selects the active backend config from both stored configs. 두 저장 설정에서 활성 백엔드 설정을 선택한다. */
  _selectActiveConfig(): ActiveAssetConfig {
    const explicit = process.env.RISU_STORAGE_TYPE;
    if (explicit === "fs") return this.fsConfigSelection();

    const explicitRemote = this.selectExplicitRemoteConfig(explicit);
    if (explicitRemote) return explicitRemote;
    const envRemote = this.selectEnvManagedRemoteConfig();
    if (envRemote) return envRemote;
    return this.selectStoredRemoteConfig() ?? this.fsConfigSelection();
  }

  /** Persists an S3 config unless managed by environment. 환경 관리가 아닐 때 S3 설정을 저장한다. */
  saveS3Config(config: StoredConfigInput): void {
    if (this.s3ManagedByEnvironment) {
      throw new Error(
        "S3 configuration is managed by server environment variables and cannot be modified via API.",
      );
    }

    const dataToSave = {
      enabled: Boolean(config.enabled),
      endpoint: textOrEmpty(config.endpoint),
      bucket: textOrEmpty(config.bucket) || "risuai-assets",
      accessKeyId: textOrEmpty(config.accessKeyId),
      secretAccessKey: textOrEmpty(config.secretAccessKey),
      region: textOrEmpty(config.region) || "us-east-1",
      forcePathStyle: config.forcePathStyle !== false,
      autoCreateBucket: config.autoCreateBucket !== false,
    };
    fs.writeFileSync(this.s3ConfigFile, JSON.stringify(dataToSave, null, 2), {
      mode: 0o600,
    });
    this.s3Config = { ...dataToSave, managedByEnvironment: false };
  }

  /** Persists an Azure SQL config unless managed by environment. 환경 관리가 아닐 때 Azure SQL 설정을 저장한다. */
  saveAzureConfig(config: StoredConfigInput): void {
    if (this.azureManagedByEnvironment) {
      throw new Error(
        "Azure SQL asset storage configuration is managed by server environment variables and cannot be modified via API.",
      );
    }

    const dataToSave = {
      enabled: Boolean(config.enabled),
      server: textOrEmpty(config.server),
      database: textOrEmpty(config.database),
      user: textOrEmpty(config.user),
      password: textOrEmpty(config.password),
      port: parseIntegerSetting(config.port, 1433),
      poolMax: parseIntegerSetting(config.poolMax, 10),
    };
    fs.writeFileSync(
      this.azureConfigFile,
      JSON.stringify(dataToSave, null, 2),
      { mode: 0o600 },
    );
    this.azureConfig = { ...dataToSave, managedByEnvironment: false };
  }

  /** Initializes the local backend and the selected remote backend. 로컬 백엔드와 선택된 원격 백엔드를 초기화한다. */
  async init(): Promise<void> {
    await this.localFs.init();
    const type = this.config.storageType;
    if (
      type === "s3" &&
      this.config.enabled &&
      (this.config.endpoint || this.config.bucket)
    ) {
      try {
        this.s3Storage = new S3AssetStorage(this.config, this.savePath);
        await this.s3Storage.init();
        this.activeStorage = this.s3Storage;
        console.log(
          `[Storage] Initialized S3 storage (${this.config.endpoint || "AWS Standard"} -> ${this.config.bucket})`,
        );
      } catch (err: unknown) {
        console.error(
          `[Storage] S3 initialization failed, falling back to Local FS: ${errorMessage(err)}`,
        );
        this.activeStorage = this.localFs;
      }
    } else if (type === "azuresql" && this.config.enabled) {
      try {
        this.azureSqlStorage = new AzureSqlAssetStorage(
          this.config,
          this.savePath,
        );
        await this.azureSqlStorage.init();
        this.activeStorage = this.azureSqlStorage;
        console.log(
          `[Storage] Initialized Azure SQL asset storage (${this.config.server}/${this.config.database})`,
        );
      } catch (err: unknown) {
        console.error(
          `[Storage] Azure SQL initialization failed, falling back to Local FS: ${errorMessage(err)}`,
        );
        this.activeStorage = this.localFs;
      }
    } else {
      this.activeStorage = this.localFs;
      console.log(
        `[Storage] Using Local FileSystem storage (${this.savePath})`,
      );
    }
  }

  /** Activates an S3 backend from a unified update payload. 통합 업데이트 페이로드로 S3 백엔드를 활성화한다. */
  async applyS3ConfigUpdate(newConfig: AssetConfigUpdate): Promise<void> {
    const mergedConfig = {
      ...this.s3Config,
      ...newConfig,
      accessKeyId: trimOrKeep(
        newConfig.accessKeyId,
        this.s3Config.accessKeyId,
      ),
      secretAccessKey: trimOrKeep(
        newConfig.secretAccessKey,
        this.s3Config.secretAccessKey,
      ),
    };
    if (!mergedConfig.enabled) {
      this.saveS3Config({ ...mergedConfig, enabled: false });
      this.s3Storage = null;

      this.activeStorage = this.localFs;
      this.config = { ...this.s3Config, storageType: "fs" };
      return;
    }
    const testResult = await S3AssetStorage.testConnection(mergedConfig);
    if (!testResult.success) throw new Error(testResult.message);

    this.saveS3Config(mergedConfig);
    // Teardown previous azure backend if active.
    // 활성 상태인 이전 azure 백엔드를 종료한다.
    if (this.azureSqlStorage) {
      try {
        await this.azureSqlStorage.close();
      } catch {
        // Teardown is best effort. 종료는 최선 시도로 수행한다.
      }
      this.azureSqlStorage = null;
    }
    this.s3Storage = new S3AssetStorage(this.s3Config, this.savePath);
    await this.s3Storage.init();
    this.activeStorage = this.s3Storage;
    this.config = { ...this.s3Config, storageType: "s3" };
  }

  /** Activates an Azure SQL backend from a unified update payload. 통합 업데이트 페이로드로 Azure SQL 백엔드를 활성화한다. */
  async applyAzureConfigUpdate(newConfig: AssetConfigUpdate): Promise<void> {
    // Map client-sent azure* fields to internal server/database/user/password keys.
    // 클라이언트가 보낸 azure* 필드를 내부 server/database/user/password 키로 매핑한다.
    const mergedConfig = {
      ...this.azureConfig,
      enabled:
        newConfig.enabled !== undefined
          ? Boolean(newConfig.enabled)
          : this.azureConfig.enabled,
      server: trimOrKeep(newConfig.azureServer, this.azureConfig.server),
      database: trimOrKeep(newConfig.azureDatabase, this.azureConfig.database),
      user: trimOrKeep(newConfig.azureUser, this.azureConfig.user),
      password:
        newConfig.azurePassword !== undefined && newConfig.azurePassword !== ""
          ? newConfig.azurePassword
          : this.azureConfig.password,
      port:
        newConfig.azurePort !== undefined && newConfig.azurePort !== ""
          ? parseIntegerSetting(newConfig.azurePort, this.azureConfig.port)
          : this.azureConfig.port,
    };
    if (!mergedConfig.enabled) {
      this.saveAzureConfig({ ...mergedConfig, enabled: false });
      if (this.azureSqlStorage) {
        try {
          await this.azureSqlStorage.close();
        } catch {
          // Teardown is best effort. 종료는 최선 시도로 수행한다.
        }
        this.azureSqlStorage = null;
      }
      this.activeStorage = this.localFs;
      this.config = { ...this.azureConfig, storageType: "fs" };
      return;
    }
    const testResult = await AzureSqlAssetStorage.testConnection(mergedConfig);
    if (!testResult.success) throw new Error(testResult.message);

    this.saveAzureConfig(mergedConfig);
    // Teardown previous s3 backend if active.
    // 활성 상태인 이전 s3 백엔드를 종료한다.
    this.s3Storage = null;
    this.azureSqlStorage = new AzureSqlAssetStorage(
      this.azureConfig,
      this.savePath,
    );
    await this.azureSqlStorage.init();
    this.activeStorage = this.azureSqlStorage;
    this.config = { ...this.azureConfig, storageType: "azuresql" };
  }

  /** Falls back to the local filesystem backend and disables remotes. 로컬 파일시스템 백엔드로 폴백하고 원격 백엔드를 비활성화한다. */
  async applyFsConfigUpdate(): Promise<void> {
    // Local Filesystem
    // 로컬 파일시스템
    if (this.s3Config.enabled && !this.s3ManagedByEnvironment) {
      this.saveS3Config({ ...this.s3Config, enabled: false });
    }

    if (this.azureConfig.enabled && !this.azureManagedByEnvironment) {
      this.saveAzureConfig({ ...this.azureConfig, enabled: false });
    }

    this.s3Storage = null;

    if (this.azureSqlStorage) {
      try {
        await this.azureSqlStorage.close();
      } catch {
        // Teardown is best effort. 종료는 최선 시도로 수행한다.
      }
      this.azureSqlStorage = null;
    }

    this.activeStorage = this.localFs;
    this.config = {
      enabled: false,
      storageType: "fs",
      managedByEnvironment: this.managedByEnvironment,
    };
  }

  /** Applies a unified config update and returns the public config. 통합 설정 업데이트를 적용하고 공개 설정을 반환한다. */
  async setConfig(newConfig: AssetConfigUpdate): Promise<PublicAssetConfig> {
    const desiredType =
      newConfig.storageType || this.config.storageType || "fs";

    if (desiredType === "s3") {
      await this.applyS3ConfigUpdate(newConfig);
    } else if (desiredType === "azuresql") {
      await this.applyAzureConfigUpdate(newConfig);
    } else {
      await this.applyFsConfigUpdate();
    }
    return this.getPublicConfig();
  }

  /** Builds the public config view for API clients. API 클라이언트용 공개 설정 뷰를 생성한다. */
  getPublicConfig(): PublicAssetConfig {
    return {
      enabled: Boolean(this.config.enabled),
      storageType: this.activeStorage.type,
      managedByEnvironment: this.managedByEnvironment,
      // S3 fields (populated even when inactive so the UI can display them)
      // S3 필드(비활성 시에도 UI 표시를 위해 채워진다)
      endpoint: this.s3Config.endpoint || "",
      bucket: this.s3Config.bucket || "risuai-assets",
      region: this.s3Config.region || "us-east-1",
      forcePathStyle: this.s3Config.forcePathStyle !== false,
      autoCreateBucket: this.s3Config.autoCreateBucket !== false,
      accessKeyId: this.s3Config.accessKeyId || "",
      hasSecretAccessKey: Boolean(this.s3Config.secretAccessKey),
      accessKeyDisplay: this.s3Config.accessKeyId
        ? `${this.s3Config.accessKeyId.slice(0, 4)}****`
        : "",
      // Azure SQL fields
      // Azure SQL 필드
      azureServer: this.azureConfig.server || "",
      azureDatabase: this.azureConfig.database || "",
      azureUser: this.azureConfig.user || "",
      azurePort: this.azureConfig.port || 1433,
      hasAzurePassword: Boolean(this.azureConfig.password),
      azureManagedByEnvironment: this.azureManagedByEnvironment,
      s3ManagedByEnvironment: this.s3ManagedByEnvironment,
    };
  }

  /** Returns the currently active storage backend. 현재 활성 저장소 백엔드를 반환한다. */
  getStorage(): LocalFsStorage | S3AssetStorage | AzureSqlAssetStorage {
    return this.activeStorage;
  }

  /** Returns the storage backend for an explicit type, if built. 명시적 타입의 저장소 백엔드를 반환한다. */
  getStorageByType(
    type: string,
  ): LocalFsStorage | S3AssetStorage | AzureSqlAssetStorage | null {
    if (type === "fs") return this.localFs;

    if (type === "s3") return this.s3Storage;

    if (type === "azuresql") return this.azureSqlStorage;

    return null;
  }

  /** Opens a write stream on the active backend. 활성 백엔드에서 기록 스트림을 연다. */
  createWriteStream(
    hexPath: string,
    options?: StreamWriteOptions,
  ): AssetWriteStreamHandle {
    const active = this.activeStorage;
    if (active.type === "fs") return active.createWriteStream(hexPath);
    if (active.type === "azuresql") return active.createWriteStream(hexPath);
    return active.createWriteStream(hexPath, options ?? {});
  }

  /** Writes a local file through the active backend. 활성 백엔드를 통해 로컬 파일을 기록한다. */
  async writeFromPath(
    hexPath: string,
    sourcePath: string,
  ): Promise<{ success: boolean }> {
    return await this.activeStorage.writeFromPath(hexPath, sourcePath);
  }

  /** Aggregates stats across all built backends. 생성된 모든 백엔드의 통계를 집계한다. */
  async getSummary(
    options: { skipS3Stats?: boolean } = {},
  ): Promise<AssetSummaryReport> {
    const { skipS3Stats = false } = options;
    const localFsStats = await this.localFs.getStats();
    let s3Stats: AssetStorageStats | null = null;
    let azureStats: AssetStorageStats | null = null;
    if (this.s3Storage) {
      if (skipS3Stats) {
        s3Stats = {
          storageType: "s3",
          bucketName: this.s3Config.bucket || "",
          endpoint: this.s3Config.endpoint || "AWS Standard",
          totalObjects: 0,
          totalSizeBytes: 0,
        };
      } else {
        try {
          s3Stats = await this.s3Storage.getStats();
        } catch {
          // Ignore S3 error. S3 오류를 무시한다.
        }
      }
    }

    if (this.azureSqlStorage) {
      try {
        azureStats = await this.azureSqlStorage.getStats();
      } catch {
        // Ignore Azure error. Azure 오류를 무시한다.
      }
    }

    return {
      activeType: this.activeStorage.type,
      localFs: localFsStats,
      s3: s3Stats,
      azuresql: azureStats,
      config: this.getPublicConfig(),
    };
  }

  /** Lists asset details for a target backend. 타깃 백엔드의 자산 상세를 나열한다. */
  async getAssetDetails(
    target: string = "active",
  ): Promise<AssetDetailsReport> {
    if (target === "fs") return await this.localFs.getAssetDetails();
    if (target === "s3" && this.s3Storage) {
      return await this.s3Storage.getAssetDetails();
    }
    if (target === "azuresql" && this.azureSqlStorage) {
      return await this.azureSqlStorage.getAssetDetails();
    }

    return await this.activeStorage.getAssetDetails();
  }

  /** Deletes asset keys from a target backend. 타깃 백엔드에서 자산 키를 삭제한다. */
  async deleteAssetKeys(
    keys: string[] | undefined,
    target: string = "active",
  ): Promise<{ deleted: number }> {
    if (!Array.isArray(keys) || keys.length === 0) return { deleted: 0 };

    const hexPaths = keys.map((k) => keyToHex(k));
    if (target === "fs") await this.localFs.remove(hexPaths);
    else if (target === "s3" && this.s3Storage) {
      await this.s3Storage.remove(hexPaths);
    } else if (target === "azuresql" && this.azureSqlStorage) {
      await this.azureSqlStorage.remove(hexPaths);
    } else await this.activeStorage.remove(hexPaths);

    return { deleted: keys.length };
  }

  /** Generates missing thumbnails on the active remote backend. 활성 원격 백엔드에서 누락 썸네일을 생성한다. */
  async generateMissingThumbnails(
    onProgress?: ThumbnailProgressSink,
  ): Promise<ThumbnailBackfillResult> {
    const active = this.activeStorage;
    if (active.type !== "s3" && active.type !== "azuresql") {
      throw new Error("Remote storage (S3 or Azure SQL) is not active");
    }

    return await active.generateMissingThumbnails(onProgress);
  }

  /** Deletes every local asset file. 모든 로컬 자산 파일을 삭제한다. */
  async cleanLocalAssets(): Promise<{ deleted: number; freedBytes: number }> {
    return await this.localFs.cleanLocalAssets();
  }

  /** Resolves the remote storage instance for a side identifier. 사이드 식별자의 원격 저장소 인스턴스를 해석한다. */
  _getSideStorage(
    side?: string,
  ): S3AssetStorage | AzureSqlAssetStorage | null {
    if (side === "s3") return this.s3Storage;
    if (side === "azuresql") return this.azureSqlStorage;
    return null;
  }
}