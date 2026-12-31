//TODO Files requiring code review
import type { ISqlStorage } from "./sqlStorage.ts";

/**
 * Value stored for one driver configuration key. Mirrors the field types of
 * {@link DriverConfigField}: text/secret/select inputs are strings, numeric
 * inputs are numbers.
 */
export type DriverConfigValue = string | number | boolean;

/** Raw driver configuration map keyed by {@link DriverConfigField.key}. */
export interface DriverConfig {
  [key: string]: DriverConfigValue | undefined;
}

/** Runtime platform supported by a storage driver. */
export type DriverPlatform = "node" | "web" | "tauri" | "android";

/** Field descriptor used by the UI to dynamically render driver connection settings. */
export interface DriverConfigField {
  key: string;
  label: string;
  type: "string" | "number" | "boolean" | "secret" | "select";
  required?: boolean;
  default?: DriverConfigValue;
  placeholder?: string;
  description?: string;
  options?: Array<{ label: string; value: string }>;
}

/** Optional feature flags declared by a storage driver. */
export interface DriverCapabilities {
  revisionRestore?: boolean;
  explorer?: boolean;
  fullTextSearch?: boolean;
  coldStorage?: boolean;
  assetCatalog?: boolean;
}

/** Declarative metadata describing a storage driver plugin. */
export interface StorageDriverManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: "1.0";
  builtIn?: boolean;
  description?: string;
  platforms: DriverPlatform[];
  configSchema: DriverConfigField[];
  capabilities?: DriverCapabilities;
}

/** Result returned by a driver connection probe. */
export interface DriverConnectionTestResult {
  ok: boolean;
  error?: string;
}

/**
 * Service Provider Interface (SPI) implemented by both official built-in
 * drivers and community-supplied external storage drivers.
 */
export interface IStorageDriver {
  readonly manifest: StorageDriverManifest;

  /**
   * Validates driver-specific configuration parameters before connection or creation.
   *
   * @param config - Raw configuration map supplied by the user or environment.
   * @returns Validation status with optional error message.
   */
  validateConfig?(config: DriverConfig): { valid: boolean; error?: string };

  /**
   * Tests whether a connection can be established with the provided configuration.
   *
   * @param config - Driver configuration parameters.
   * @returns Connection test outcome.
   */
  testConnection(config: DriverConfig): Promise<DriverConnectionTestResult>;

  /**
   * Instantiates an {@link ISqlStorage} backend using the provided configuration.
   *
   * @param config - Driver configuration parameters.
   * @returns Configured {@link ISqlStorage} instance.
   */
  createStorage(config: DriverConfig): Promise<ISqlStorage>;
}

/**
 * Registry that holds available built-in and dynamically loaded storage drivers.
 */
export class StorageDriverRegistry {
  private readonly drivers = new Map<string, IStorageDriver>();

  /**
   * Registers a storage driver by its manifest ID.
   *
   * @param driver - Storage driver implementation to register.
   */
  register(driver: IStorageDriver): void {
    const id = driver.manifest.id.trim();
    if (!id) {
      throw new Error("Storage driver manifest id must be non-empty");
    }
    // Manifests may come from untrusted external drivers, so re-check the
    // runtime value even though the declared type is the literal "1.0".
    const apiVersion: string = driver.manifest.apiVersion;
    if (apiVersion !== "1.0") {
      throw new Error(
        `Unsupported storage driver apiVersion: ${apiVersion}`,
      );
    }
    this.drivers.set(id, driver);
  }

  /**
   * Unregisters a storage driver by ID.
   *
   * @param id - Driver manifest ID.
   * @returns `true` if a driver was removed.
   */
  unregister(id: string): boolean {
    return this.drivers.delete(id);
  }

  /**
   * Retrieves a registered storage driver by ID.
   *
   * @param id - Driver manifest ID.
   * @returns The registered driver, or `undefined` if not found.
   */
  get(id: string): IStorageDriver | undefined {
    return this.drivers.get(id);
  }

  /**
   * Lists manifests of all registered drivers, optionally filtered by runtime platform.
   *
   * @param platform - Optional platform filter.
   * @returns Array of matching driver manifests.
   */
  list(platform?: DriverPlatform): StorageDriverManifest[] {
    const manifests: StorageDriverManifest[] = [];
    for (const driver of this.drivers.values()) {
      if (!platform || driver.manifest.platforms.includes(platform)) {
        manifests.push(driver.manifest);
      }
    }
    return manifests;
  }

  /**
   * Checks whether a driver with the given ID is registered.
   *
   * @param id - Driver manifest ID.
   * @returns `true` if registered.
   */
  has(id: string): boolean {
    return this.drivers.has(id);
  }
}
