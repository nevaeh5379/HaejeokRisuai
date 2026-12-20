import fs from "node:fs";
import * as path from "path";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";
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

/** Stored S3 config file shape. 저장된 S3 설정 파일 형태입니다. */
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

/** Stored S3 config plus its environment-management flag. 환경 관리 플래그가 추가된 저장된 S3 설정입니다. */
interface ManagedS3Config extends StoredS3Config {
  managedByEnvironment: boolean;
}

/** Stored Azure SQL config file shape. 저장된 Azure SQL 설정 파일 형태입니다. */
interface StoredAzureConfig {
  enabled: boolean;
  server: string;
  database: string;
  user: string;
  password: string;
  port: number;
  poolMax: number;
}

/** Stored Azure config plus its environment-management flag. 환경 관리 플래그가 추가된 저장된 Azure 설정입니다. */
interface ManagedAzureConfig extends StoredAzureConfig {
  managedByEnvironment: boolean;
}

/** Loose config payload accepted by the savers. 저장기가 수신하는 느슨한 설정 페이로드입니다. */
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

/** Public config view returned to clients. 클라이언트에 반환되는 공개 설정 뷰입니다. */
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

/** Aggregated storage summary across backends. 백엔드 전체의 집계 저장소 요약입니다. */
export interface AssetSummaryReport {
  activeType: string;
  localFs: AssetStorageStats;
  s3: AssetStorageStats | null;
  azuresql: AssetStorageStats | null;
  config: PublicAssetConfig;
}

/**
 * Reads one environment variable chain, returning the first truthy value.
 * 환경 변수 체인을 읽어 첫 번째 참인 값을 반환합니다.
 */
function firstEnvValue(...keys: string[]): string {
  for (const key of keys) {
    const value = process.env[key];
    if (value) return value;
  }
  return "";
}

/**
 * Reads one loose config value as text, defaulting to the empty string.
 * 느슨한 설정 값 하나를 텍스트로 읽며 기본값은 빈 문자열입니다.
 */
function textOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Trims one optional incoming text field, keeping the fallback otherwise.
 * 선택적 수신 텍스트 필드를 자르고 그 외에는 폴백을 유지합니다.
 */
function trimOrKeep(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value.trim() : fallback;
}

/**
 * Reads one string field from a parsed config object.
 * 파싱된 설정 객체에서 문자열 필드 하나를 읽습니다.
 */
function stringField(
  source: JsonObject,
  key: string,
  fallback: string,
): string {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : fallback;
}

/**
 * Reads one boolean field from a parsed config object.
 * 파싱된 설정 객체에서 불리언 필드 하나를 읽습니다.
 */
function booleanField(
  source: JsonObject,
  key: string,
  fallback: boolean,
): boolean {
  const value = objectProperty(source, key);
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Reads one finite numeric field from a parsed config object.
 * 파싱된 설정 객체에서 유한한 수치 필드 하나를 읽습니다.
 */
function numberField(
  source: JsonObject,
  key: string,
  fallback: number,
): number {
  const value = objectProperty(source, key);
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

/**
 * Builds the default stored S3 config.
 * 기본 저장된 S3 설정을 만듭니다.
 */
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

/**
 * Builds the default stored Azure config.
 * 기본 저장된 Azure 설정을 만듭니다.
 */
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

/**
 * Merges typed fields of one parsed S3 config file over the defaults.
 * 파싱된 S3 설정 파일의 타입 지정 필드를 기본값 위에 병합합니다.
 */
function mergeStoredS3Config(
  defaults: StoredS3Config,
  parsed: JsonObject | null,
): StoredS3Config {
  if (!parsed) return defaults;
  return {
    enabled: booleanField(parsed, "enabled", defaults.enabled),
    endpoint: stringField(parsed, "endpoint", defaults.endpoint),
    bucket: stringField(parsed, "bucket", defaults.bucket),
    accessKeyId: stringField(parsed, "accessKeyId", defaults.accessKeyId),
    secretAccessKey: stringField(
      parsed,
      "secretAccessKey",
      defaults.secretAccessKey,
    ),
    region: stringField(parsed, "region", defaults.region),
    forcePathStyle: booleanField(
      parsed,
      "forcePathStyle",
      defaults.forcePathStyle,
    ),
    autoCreateBucket: booleanField(
      parsed,
      "autoCreateBucket",
      defaults.autoCreateBucket,
    ),
  };
}

/**
 * Merges typed fields of one parsed Azure config file over the defaults.
 * 파싱된 Azure 설정 파일의 타입 지정 필드를 기본값 위에 병합합니다.
 */
function mergeStoredAzureConfig(
  defaults: StoredAzureConfig,
  parsed: JsonObject | null,
): StoredAzureConfig {
  if (!parsed) return defaults;
  return {
    enabled: booleanField(parsed, "enabled", defaults.enabled),
    server: stringField(parsed, "server", defaults.server),
    database: stringField(parsed, "database", defaults.database),
    user: stringField(parsed, "user", defaults.user),
    password: stringField(parsed, "password", defaults.password),
    port: numberField(parsed, "port", defaults.port),
    poolMax: numberField(parsed, "poolMax", defaults.poolMax),
  };
}

/** Asset storage manager facade over the fs, S3, and Azure SQL backends.
 * fs, S3, Azure SQL 백엔드 위의 자산 저장소 관리 파사드입니다. */
export class AssetStorageManager {
  /** Storage root directory passed by the service layer. 서비스 계층이 전달하는 저장소 루트 디렉터리입니다. */
  savePath: string;

  /** Path of the persisted S3 config file. 저장된 S3 설정 파일 경로입니다. */
  s3ConfigFile: string;

  /** Path of the persisted Azure SQL config file. 저장된 Azure SQL 설정 파일 경로입니다. */
  azureConfigFile: string;

  /** Whether S3 config comes from environment variables. S3 설정이 환경 변수에서 오는지 여부입니다. */
  s3ManagedByEnvironment: boolean;

  /** Whether Azure config comes from environment variables. Azure 설정이 환경 변수에서 오는지 여부입니다. */
  azureManagedByEnvironment: boolean;

  /** Whether any backend is environment managed. 어느 백엔드든 환경 관리 여부입니다. */
  managedByEnvironment: boolean;

  /** Always-available local filesystem backend. 항상 사용 가능한 로컬 파일시스템 백엔드입니다. */
  localFs: LocalFsStorage;

  /** Initialized S3 backend, when active. 활성 시 초기화된 S3 백엔드입니다. */
  s3Storage: S3AssetStorage | null = null;

  /** Initialized Azure SQL backend, when active. 활성 시 초기화된 Azure SQL 백엔드입니다. */
  azureSqlStorage: AzureSqlAssetStorage | null = null;

  /** Currently active backend. 현재 활성 백엔드입니다. */
  activeStorage: LocalFsStorage | S3AssetStorage | AzureSqlAssetStorage;

  /** Resolved S3 config. 해석된 S3 설정입니다. */
  s3Config: ManagedS3Config;

  /** Resolved Azure SQL config. 해석된 Azure SQL 설정입니다. */
  azureConfig: ManagedAzureConfig;

  /** Active backend selection. 활성 백엔드 선택입니다. */
  config: ActiveAssetConfig;

  /**
   * Builds the manager and resolves both stored configs.
   * 관리자를 만들고 두 저장 설정을 해석합니다.
   */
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

    // Load both configs; pick the active backend.
    // 두 설정을 로드하고 활성 백엔드를 선택합니다.
    this.s3Config = this.loadS3Config();
    this.azureConfig = this.loadAzureConfig();
    this.config = this._selectActiveConfig();
  }

  /**
   * Reads and parses one JSON config file with a logging prefix.
   * 로그 접두사와 함께 하나의 JSON 설정 파일을 읽고 파싱합니다.
   */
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

  /**
   * Applies the bootstrap environment config when no file exists.
   * 파일이 없을 때 부트스트랩 환경 설정을 적용합니다.
   */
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

  /**
   * Loads the stored S3 config, bootstrapping when appropriate.
   * 필요 시 부트스트랩하며 저장된 S3 설정을 로드합니다.
   */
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

  /**
   * Builds the environment-managed S3 config.
   * 환경 관리 S3 설정을 만듭니다.
   */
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

  /**
   * Loads the effective S3 config for the manager.
   * 관리자를 위한 유효한 S3 설정을 로드합니다.
   */
  loadS3Config(): ManagedS3Config {
    const stored = this.readStoredS3Config();
    if (this.s3ManagedByEnvironment) return this.buildEnvManagedS3Config();
    return { ...stored, managedByEnvironment: false };
  }

  /**
   * Loads the stored Azure config from its config file.
   * 설정 파일에서 저장된 Azure 설정을 로드합니다.
   */
  readStoredAzureConfig(): StoredAzureConfig {
    const defaults = defaultStoredAzureConfig();
    if (!fs.existsSync(this.azureConfigFile)) return defaults;
    return mergeStoredAzureConfig(
      defaults,
      this.readJsonConfigFile(this.azureConfigFile, "[AzureSql Storage]"),
    );
  }

  /**
   * Builds the environment-managed Azure SQL config.
   * 환경 관리 Azure SQL 설정을 만듭니다.
   */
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
      port: parseInt(process.env.AZURE_ASSET_PORT || "1433", 10),
      poolMax: parseInt(process.env.AZURE_ASSET_POOL_MAX || "10", 10),
      managedByEnvironment: true,
    };
  }

  /**
   * Loads the effective Azure SQL config for the manager.
   * 관리자를 위한 유효한 Azure SQL 설정을 로드합니다.
   */
  loadAzureConfig(): ManagedAzureConfig {
    const stored = this.readStoredAzureConfig();
    if (this.azureManagedByEnvironment) {
      return this.buildEnvManagedAzureConfig();
    }
    return { ...stored, managedByEnvironment: false };
  }

  // Pick the active config, preferring explicit RISU_STORAGE_TYPE, then
  // azure (if enabled), then s3 (if enabled), then fs. The on-disk configs
  // for s3 and azuresql are preserved independently so switching keeps
  // credentials around.
  // 활성 설정을 선택합니다: 명시적 RISU_STORAGE_TYPE, 다음 azure(활성 시),
  // 다음 s3(활성 시), 다음 fs. 디스크의 s3/azuresql 설정은 각각
  // 보존되어 전환 시에도 자격 증명이 유지됩니다.
  /**
   * Builds the fs-only config selection.
   * fs 전용 설정 선택을 만듭니다.
   */
  fsConfigSelection(): ActiveAssetConfig {
    return {
      enabled: false,
      storageType: "fs",
      managedByEnvironment: this.managedByEnvironment,
    };
  }

  /**
   * Selects an explicitly requested remote backend config, if enabled.
   * 명시적으로 요청된 원격 백엔드 설정을 (활성 시) 선택합니다.
   */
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

  /**
   * Selects the remote config whose managed-by-env flag is set.
   * 환경 관리 플래그가 설정된 원격 설정을 선택합니다.
   */
  selectEnvManagedRemoteConfig(): ActiveAssetConfig | null {
    // No explicit type: prefer whichever managed-by-env flag is set,
    // then fall back to the stored configs.
    // 명시적 타입 없음: 환경 관리 플래그를 우선하고,
    // 그 다음 저장 설정으로 폴백합니다.
    if (this.azureManagedByEnvironment && this.azureConfig.enabled) {
      return { ...this.azureConfig, storageType: "azuresql" };
    }
    if (this.s3ManagedByEnvironment && this.s3Config.enabled) {
      return { ...this.s3Config, storageType: "s3" };
    }
    return null;
  }

  /**
   * Selects the remote config that is enabled on disk.
   * 디스크에서 활성화된 원격 설정을 선택합니다.
   */
  selectStoredRemoteConfig(): ActiveAssetConfig | null {
    if (this.azureConfig.enabled) {
      return { ...this.azureConfig, storageType: "azuresql" };
    }
    if (this.s3Config.enabled) return { ...this.s3Config, storageType: "s3" };
    return null;
  }

  /**
   * Selects the active backend config from both stored configs.
   * 두 저장 설정에서 활성 백엔드 설정을 선택합니다.
   */
  _selectActiveConfig(): ActiveAssetConfig {
    const explicit = process.env.RISU_STORAGE_TYPE;
    if (explicit === "fs") return this.fsConfigSelection();

    const explicitRemote = this.selectExplicitRemoteConfig(explicit);
    if (explicitRemote) return explicitRemote;
    const envRemote = this.selectEnvManagedRemoteConfig();
    if (envRemote) return envRemote;
    return this.selectStoredRemoteConfig() ?? this.fsConfigSelection();
  }

  /**
   * Persists one S3 config unless the environment manages it.
   * 환경이 관리하지 않는 한 하나의 S3 설정을 저장합니다.
   */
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

  /**
   * Persists one Azure SQL config unless the environment manages it.
   * 환경이 관리하지 않는 한 하나의 Azure SQL 설정을 저장합니다.
   */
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

  /**
   * Initializes the local backend and the selected remote backend.
   * 로컬 백엔드와 선택된 원격 백엔드를 초기화합니다.
   */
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

  /**
   * Activates one S3 backend from a unified update payload.
   * 통합 업데이트 페이로드로 하나의 S3 백엔드를 활성화합니다.
   */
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
    // 활성 상태인 이전 azure 백엔드를 종료합니다.
    if (this.azureSqlStorage) {
      try {
        await this.azureSqlStorage.close();
      } catch {
        // Teardown is best effort. 종료는 최선 방식입니다.
      }
      this.azureSqlStorage = null;
    }
    this.s3Storage = new S3AssetStorage(this.s3Config, this.savePath);
    await this.s3Storage.init();
    this.activeStorage = this.s3Storage;
    this.config = { ...this.s3Config, storageType: "s3" };
  }

  /**
   * Activates one Azure SQL backend from a unified update payload.
   * 통합 업데이트 페이로드로 하나의 Azure SQL 백엔드를 활성화합니다.
   */
  async applyAzureConfigUpdate(newConfig: AssetConfigUpdate): Promise<void> {
    // Map client-sent azure* fields to the internal server/database/
    // user/password keys that AzureSqlAssetStorage expects.
    // 클라이언트가 보낸 azure* 필드를 AzureSqlAssetStorage가 기대하는
    // 내부 server/database/user/password 키로 매핑합니다.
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
          // Teardown is best effort. 종료는 최선 방식입니다.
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
    // 활성 상태인 이전 s3 백엔드를 종료합니다.
    this.s3Storage = null;
    this.azureSqlStorage = new AzureSqlAssetStorage(
      this.azureConfig,
      this.savePath,
    );
    await this.azureSqlStorage.init();
    this.activeStorage = this.azureSqlStorage;
    this.config = { ...this.azureConfig, storageType: "azuresql" };
  }

  /**
   * Falls back to the local filesystem backend and disables remotes.
   * 로컬 파일시스템 백엔드로 폴백하고 원격 백엔드를 비활성화합니다.
   */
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
        // Teardown is best effort. 종료는 최선 방식입니다.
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

  // Accepts a unified update payload. The `storageType` field selects which
  // backend to activate; omitting it keeps the current backend.
  // 통합 업데이트 페이로드를 수신합니다. `storageType` 필드가 활성화할
  // 백엔드를 선택하며, 생략하면 현재 백엔드를 유지합니다.
  /**
   * Applies one unified config update and returns the public config.
   * 하나의 통합 설정 업데이트를 적용하고 공개 설정을 반환합니다.
   */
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

  /**
   * Builds the public config view for API clients.
   * API 클라이언트용 공개 설정 뷰를 만듭니다.
   */
  getPublicConfig(): PublicAssetConfig {
    return {
      enabled: Boolean(this.config.enabled),
      storageType: this.activeStorage.type,
      managedByEnvironment: this.managedByEnvironment,
      // S3 fields (populated even when inactive so the UI can display them)
      // S3 필드(비활성 시에도 UI 표시를 위해 채워짐)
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

  /**
   * Returns the currently active storage backend.
   * 현재 활성 저장소 백엔드를 반환합니다.
   */
  getStorage(): LocalFsStorage | S3AssetStorage | AzureSqlAssetStorage {
    return this.activeStorage;
  }

  /**
   * Returns the storage backend for one explicit type, when built.
   * 명시적 타입에 대한 저장소 백엔드를 (생성된 경우) 반환합니다.
   */
  getStorageByType(
    type: string,
  ): LocalFsStorage | S3AssetStorage | AzureSqlAssetStorage | null {
    if (type === "fs") return this.localFs;

    if (type === "s3") return this.s3Storage;

    if (type === "azuresql") return this.azureSqlStorage;

    return null;
  }

  /**
   * Opens a write stream on the active backend.
   * 활성 백엔드에서 기록 스트림을 엽니다.
   */
  createWriteStream(
    hexPath: string,
    options?: StreamWriteOptions,
  ): AssetWriteStreamHandle {
    const active = this.activeStorage;
    if (active.type === "fs") return active.createWriteStream(hexPath);
    if (active.type === "azuresql") return active.createWriteStream(hexPath);
    return active.createWriteStream(hexPath, options ?? {});
  }

  /**
   * Writes one local file through the active backend.
   * 활성 백엔드를 통해 로컬 파일 하나를 기록합니다.
   */
  async writeFromPath(
    hexPath: string,
    sourcePath: string,
  ): Promise<{ success: boolean }> {
    return await this.activeStorage.writeFromPath(hexPath, sourcePath);
  }

  /**
   * Aggregates stats across all built backends.
   * 생성된 모든 백엔드의 통계를 집계합니다.
   */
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
          // Ignore S3 error
          // S3 오류를 무시합니다.
        }
      }
    }

    if (this.azureSqlStorage) {
      try {
        azureStats = await this.azureSqlStorage.getStats();
      } catch {
        // Ignore Azure error
        // Azure 오류를 무시합니다.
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

  /**
   * Lists asset details for one target backend.
   * 하나의 타깃 백엔드에 대한 자산 상세를 나열합니다.
   */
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

  /**
   * Deletes asset keys from one target backend.
   * 하나의 타깃 백엔드에서 자산 키를 삭제합니다.
   */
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

  /**
   * Generates missing thumbnails on the active remote backend.
   * 활성 원격 백엔드에서 누락 썸네일을 생성합니다.
   */
  async generateMissingThumbnails(
    onProgress?: ThumbnailProgressSink,
  ): Promise<ThumbnailBackfillResult> {
    const active = this.activeStorage;
    if (active.type !== "s3" && active.type !== "azuresql") {
      throw new Error("Remote storage (S3 or Azure SQL) is not active");
    }

    return await active.generateMissingThumbnails(onProgress);
  }

  /**
   * Deletes every local asset file.
   * 모든 로컬 자산 파일을 삭제합니다.
   */
  async cleanLocalAssets(): Promise<{ deleted: number; freedBytes: number }> {
    return await this.localFs.cleanLocalAssets();
  }

  // Resolve the storage instance for a given side identifier.
  // side ∈ {'local','s3','azuresql'}.
  /**
   * Resolves the remote storage instance for one side identifier.
   * 하나의 사이드 식별자에 대한 원격 저장소 인스턴스를 해석합니다.
   */
  _getSideStorage(
    side?: string,
  ): S3AssetStorage | AzureSqlAssetStorage | null {
    if (side === "s3") return this.s3Storage;
    if (side === "azuresql") return this.azureSqlStorage;
    return null;
  }
}