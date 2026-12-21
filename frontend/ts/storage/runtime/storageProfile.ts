/**
 * Configuration that determines where the application stores its data.
 * 애플리케이션 데이터 저장 위치를 결정하는 설정.
 *
 * @module storageProfile
 */

import { objectProperty } from "@risuai/protocol/objectProperty.ts";

/**
 * The key used to store and retrieve the storage profile from `localStorage`.
 * `localStorage`에서 저장 설정을 읽고 쓰기 위해 사용하는 키.
 *
 * The `v1` suffix denotes the current version of the storage profile schema.
 * `v1` 접미사는 현재 저장 설정 스키마 버전 의미.
 */
export const STORAGE_PROFILE_KEY = "risu-storage-profile-v1";

/**
 * The platform the application is currently running on.
 * 애플리케이션이 실행 중인 플랫폼.
 */
export type StorageProfilePlatform = "web" | "tauri" | "capacitor" | "node";

/**
 * A storage profile that saves data locally on the current device.
 * 현재 기기에 데이터를 로컬로 저장하는 설정.
 */
export interface LocalStorageProfile {
  /** Profile schema version. Always `1`. / 설정 스키마 버전. 항상 `1`. */
  readonly version: 1;
  /** Storage mode. / 저장 모드. */
  readonly mode: "local";
}

/**
 * A storage profile that saves data to a remote server.
 * 원격 서버에 데이터를 저장하는 설정.
 */
export interface RemoteStorageProfile {
  /** Profile schema version. Always `1`. / 설정 스키마 버전. 항상 `1`. */
  readonly version: 1;
  /** Storage mode. / 저장 모드. */
  readonly mode: "remote";
  /**
   * The base URL of the remote storage server. Must be an origin only (no path, query, or fragment).
   * 원격 저장 서버 기본 URL. Origin 형태여야 함 (경로, 쿼리, 프래그먼트 제외).
   */
  readonly baseUrl: string;
  /**
   * Whether to allow insecure HTTP connections. HTTPS is always allowed.
   * 보안되지 않은 HTTP 연결 허용 여부. HTTPS는 항상 허용.
   */
  readonly allowInsecureHttp: boolean;
}

/**
 * A union type representing either a local or remote storage profile.
 * 로컬 또는 원격 저장 설정 통합 타입.
 */
export type StorageProfile = LocalStorageProfile | RemoteStorageProfile;

/**
 * A minimal interface for a storage mechanism (like `localStorage`) used to persist the profile.
 * 설정 영구 저장을 위한 저장 메커니즘(예: `localStorage`) 최소 인터페이스.
 */
export interface StorageProfileStore {
  /**
   * Retrieves the value associated with the given key. Returns `null` if not found.
   * 지정된 키의 값 조회. 없으면 `null` 반환.
   */
  getItem(key: string): string | null;
  /**
   * Stores the given value under the specified key, overwriting any existing value.
   * 지정된 키에 값 저장. 기존 값은 덮어씀.
   */
  setItem(key: string, value: string): void;
  /**
   * Removes the value associated with the given key.
   * 지정된 키의 값 제거.
   */
  removeItem(key: string): void;
}

/**
 * Error thrown when a storage profile or server URL is invalid.
 * 저장 설정이나 서버 URL이 유효하지 않을 때 발생하는 오류.
 */
export class StorageProfileError extends Error {
  /**
   * Creates a new StorageProfileError.
   * 새로운 StorageProfileError 생성.
   *
   * @param message - The error message. / 오류 메시지.
   */
  constructor(message: string) {
    super(message);
    this.name = "StorageProfileError";
  }
}

/**
 * Options used for validating a remote storage server URL.
 * 원격 저장 서버 URL 검증 옵션.
 */
export interface RemoteStorageUrlOptions {
  /** Whether insecure HTTP is permitted. / 보안되지 않은 HTTP 허용 여부. */
  allowInsecureHttp: boolean;
  /** The platform where the URL was entered. / URL이 입력된 플랫폼. */
  platform: StorageProfilePlatform;
  /**
   * The protocol of the current page. Used to prevent mixed-content errors in browsers.
   * 현재 페이지 프로토콜. 브라우저 혼합 콘텐츠(Mixed Content) 오류 방지용.
   * Example: `"https:"`. / 예: `"https:"`.
   */
  pageProtocol?: string;
}

/**
 * A validated remote storage server URL. Ensures the URL is a valid origin.
 * 검증된 원격 저장 서버 URL. 유효한 Origin임을 보장.
 *
 * This class should only be instantiated via the `parse()` or `tryParse()` methods.
 * `parse()` 또는 `tryParse()` 메서드를 통해서만 생성 권장.
 */
function assertHttpProtocol(url: URL): void {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new StorageProfileError(
      "The storage server must use HTTPS or HTTP.",
    );
  }
}

function assertNoCredentials(url: URL): void {
  if (url.username || url.password) {
    throw new StorageProfileError(
      "The storage server URL must not contain credentials.",
    );
  }
}

function assertOriginOnly(url: URL): void {
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new StorageProfileError(
      "The storage server URL must contain only an origin, without a path, query, or fragment.",
    );
  }
}

function assertInsecureHttpAllowed(
  url: URL,
  options: RemoteStorageUrlOptions,
): void {
  if (url.protocol === "http:" && !options.allowInsecureHttp) {
    throw new StorageProfileError(
      "HTTP storage servers require explicit insecure HTTP approval.",
    );
  }
}

function assertNoMixedContent(
  url: URL,
  options: RemoteStorageUrlOptions,
): void {
  if (
    options.platform === "web" &&
    options.pageProtocol === "https:" &&
    url.protocol === "http:"
  ) {
    throw new StorageProfileError(
      "An HTTPS web app cannot connect to an HTTP storage server because browsers block mixed content.",
    );
  }
}

export class RemoteStorageUrl {
  /**
   * The internal validated URL object.
   * 내부 검증 완료된 URL 객체.
   */
  private readonly url: URL;

  /**
   * Wraps a pre-validated URL.
   * 이미 검증된 URL을 래핑.
   *
   * @param url - The validated URL object. / 검증된 URL 객체.
   */
  private constructor(url: URL) {
    this.url = url;
  }

  /**
   * The origin of the URL (e.g., `https://example.com`).
   * URL의 Origin (예: `https://example.com`).
   */
  get origin(): string {
    return this.url.origin;
  }

  /**
   * Returns `true` if the URL uses the insecure `http:` protocol.
   * `http:` 프로토콜 사용 시 `true` 반환.
   */
  get isInsecureHttp(): boolean {
    return this.url.protocol === "http:";
  }

  /**
   * Validates the provided input string and returns a `RemoteStorageUrl` instance.
   * 입력 문자열을 검증하여 `RemoteStorageUrl` 인스턴스 반환.
   *
   * @param input - The URL string to parse. Leading/trailing whitespace is trimmed. / 파싱할 URL 문자열. 앞뒤 공백 제거됨.
   * @param options - Validation options. / 검증 옵션.
   * @returns A validated `RemoteStorageUrl` instance. / 검증된 `RemoteStorageUrl` 인스턴스.
   * @throws {StorageProfileError} If the input is empty, not a valid URL, or fails validation rules. / 입력값이 비어 있거나, 유효하지 않은 URL이거나, 검증 규칙 위반 시 발생.
   */
  static parse(
    input: string,
    options: RemoteStorageUrlOptions,
  ): RemoteStorageUrl {
    const value = input.trim();
    if (!value) {
      throw new StorageProfileError("Enter a storage server URL.");
    }

    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new StorageProfileError("The storage server URL is invalid.");
    }

    RemoteStorageUrl.assertAllowed(url, options);
    return new RemoteStorageUrl(url);
  }

  /**
   * Attempts to validate the provided input. Returns `null` instead of throwing on failure.
   * 입력값 검증 시도. 실패 시 오류 대신 `null` 반환.
   *
   * @param input - The value to validate. / 검증할 값.
   * @param options - Validation options. / 검증 옵션.
   * @returns A validated `RemoteStorageUrl` instance, or `null` if validation fails. / 검증된 `RemoteStorageUrl` 인스턴스 또는 검증 실패 시 `null`.
   */
  static tryParse(
    input: unknown,
    options: RemoteStorageUrlOptions,
  ): RemoteStorageUrl | null {
    if (typeof input !== "string") return null;
    try {
      return RemoteStorageUrl.parse(input, options);
    } catch {
      return null;
    }
  }

  /**
   * Validates the URL against security and format rules.
   * URL 보안 및 형식 규칙 검증.
   *
   * Checks are performed in this order: protocol, credentials, path/query/fragment, HTTP approval, and mixed-content.
   * 검사 순서: 프로토콜 → 인증 정보 → 경로/쿼리/프래그먼트 → HTTP 허용 여부 → 혼합 콘텐츠.
   *
   * @param url - The URL to validate. / 검증할 URL.
   * @param options - Validation options. / 검증 옵션.
   * @throws {StorageProfileError} On the first validation failure. / 첫 검증 실패 시 발생.
   */
  private static assertAllowed(
    url: URL,
    options: RemoteStorageUrlOptions,
  ): void {
    assertHttpProtocol(url);
    assertNoCredentials(url);
    assertOriginOnly(url);
    assertInsecureHttpAllowed(url, options);
    assertNoMixedContent(url, options);
  }

  /**
   * Compares this URL with another for equality based on their origins.
   * Origin 기준 URL 동일 여부 비교.
   *
   * @param other - The other URL to compare with. / 비교 대상 URL.
   * @returns `true` if both origins are identical. / 두 Origin이 동일하면 `true`.
   */
  equals(other: RemoteStorageUrl): boolean {
    return this.origin === other.origin;
  }

  /**
   * Returns the URL as a string (the origin).
   * URL을 문자열(Origin)로 반환.
   *
   * @returns The origin string. / Origin 문자열.
   */
  toString(): string {
    return this.origin;
  }

  /**
   * Returns the URL as a string (the origin).
   * URL을 문자열(Origin)로 반환.
   *
   * @returns The origin string. / Origin 문자열.
   */
  valueOf(): string {
    return this.origin;
  }
}

/**
 * Factory class for creating and parsing `StorageProfile` objects.
 * `StorageProfile` 객체 생성 및 파싱을 위한 팩토리 클래스.
 */
export class StorageProfileFactory {
  /**
   * Private constructor to prevent instantiation.
   * 인스턴스화 방지를 위한 비공개 생성자.
   */
  private constructor() {}

  /**
   * Creates a new local storage profile.
   * 새로운 로컬 저장 설정 생성.
   *
   * @returns A `LocalStorageProfile` instance. / `LocalStorageProfile` 인스턴스.
   */
  static local(): LocalStorageProfile {
    return { version: 1, mode: "local" };
  }

  /**
   * Creates a new remote storage profile after validating the provided base URL.
   * base URL 검증 후 새로운 원격 저장 설정 생성.
   *
   * @param baseUrl - The URL of the remote storage server. / 원격 저장 서버 URL.
   * @param options - Validation options for the server URL. / 서버 URL 검증 옵션.
   * @returns A `RemoteStorageProfile` instance. / `RemoteStorageProfile` 인스턴스.
   * @throws {StorageProfileError} If the `baseUrl` is invalid or fails validation. / `baseUrl`이 유효하지 않거나 검증 실패 시 발생.
   */
  static remote(
    baseUrl: string,
    options: RemoteStorageUrlOptions,
  ): RemoteStorageProfile {
    return {
      version: 1,
      mode: "remote",
      baseUrl: RemoteStorageUrl.parse(baseUrl, options).origin,
      allowInsecureHttp: options.allowInsecureHttp,
    };
  }

  /**
   * Parses raw data into a `StorageProfile`. Returns `null` if the data is invalid.
   * 원시 데이터를 `StorageProfile`로 파싱. 유효하지 않으면 `null` 반환.
   *
   * For remote profiles, only the structural validity and `allowInsecureHttp` flag are checked.
   * 원격 설정의 경우 구조적 유효성과 `allowInsecureHttp` 플래그만 검사.
   *
   * @param value - The data to parse. / 파싱할 데이터.
   * @returns A `StorageProfile` instance, or `null` if the data cannot be parsed. / `StorageProfile` 인스턴스 또는 파싱 실패 시 `null`.
   */
  static parse(value: unknown): StorageProfile | null {
    if (!value || typeof value !== "object") return null;
    const version = objectProperty(value, "version");
    if (version !== 1) return null;
    const mode = objectProperty(value, "mode");
    if (mode === "local") return StorageProfileFactory.local();
    if (mode !== "remote") return null;
    const baseUrl = objectProperty(value, "baseUrl");
    const allowInsecureHttp = objectProperty(value, "allowInsecureHttp");
    if (
      typeof baseUrl !== "string" ||
      typeof allowInsecureHttp !== "boolean"
    ) {
      return null;
    }

    const url = RemoteStorageUrl.tryParse(baseUrl, {
      allowInsecureHttp,
      platform: "node",
    });
    if (!url) return null;

    return {
      version: 1,
      mode: "remote",
      baseUrl: url.origin,
      allowInsecureHttp,
    };
  }

  /**
   * Type guard to check if the provided value can be parsed as a `StorageProfile`.
   * 값이 `StorageProfile`로 파싱 가능한지 확인하는 타입 가드.
   *
   * @param value - The value to check. / 확인할 값.
   * @returns `true` if the value is a valid `StorageProfile`. / 유효한 `StorageProfile`이면 `true`.
   */
  static isStorageProfile(value: unknown): boolean {
    return StorageProfileFactory.parse(value) !== null;
  }
}

function callStorageFunction(
  fn: unknown,
  receiver: object,
  args: string[],
): unknown {
  if (typeof fn !== "function") return undefined;
  return Reflect.apply(fn, receiver, args);
}

function readLocalStorageStore(): StorageProfileStore | null {
  const candidate = objectProperty(globalThis, "localStorage");
  if (candidate === null || typeof candidate !== "object") return null;
  const getItem = objectProperty(candidate, "getItem");
  const setItem = objectProperty(candidate, "setItem");
  const removeItem = objectProperty(candidate, "removeItem");
  if (
    typeof getItem !== "function" ||
    typeof setItem !== "function" ||
    typeof removeItem !== "function"
  ) {
    return null;
  }
  return {
    getItem: (key) => {
      const value = callStorageFunction(getItem, candidate, [key]);
      return typeof value === "string" ? value : null;
    },
    setItem: (key, value) => {
      callStorageFunction(setItem, candidate, [key, value]);
    },
    removeItem: (key) => {
      callStorageFunction(removeItem, candidate, [key]);
    },
  };
}

/**
 * Repository for reading, writing, and deleting the storage profile via a `StorageProfileStore`.
 * `StorageProfileStore`를 통해 저장 설정을 읽고 쓰는 저장소 클래스.
 */
export class StorageProfileRepository {
  /**
   * The store used for persistence.
   * 영구 저장소.
   */
  private readonly store: StorageProfileStore;

  /**
   * The key used to identify the profile in the store.
   * 저장소 내 설정 식별 키.
   */
  readonly key: string;

  /**
   * Creates a new repository for the given store.
   * 지정된 저장소를 사용하는 Repository 생성.
   *
   * @param store - The store to use for reading/writing. / 읽기/쓰기에 사용할 저장소.
   * @param key - The key to store the profile under. Defaults to `STORAGE_PROFILE_KEY`. / 저장 키. 기본값은 `STORAGE_PROFILE_KEY`.
   */
  constructor(store: StorageProfileStore, key: string = STORAGE_PROFILE_KEY) {
    this.store = store;
    this.key = key;
  }

  /**
   * Creates a repository that uses `globalThis.localStorage` as the store.
   * `globalThis.localStorage`를 사용하는 Repository 생성.
   *
   * @returns A `StorageProfileRepository` using `localStorage`. / `localStorage` 기반 `StorageProfileRepository` 인스턴스.
   * @throws {StorageProfileError} If `localStorage` is not available in the environment. / `localStorage` 사용 불가 시 발생.
   */
  static default(): StorageProfileRepository {
    try {
      const store = readLocalStorageStore();
      if (!store) {
        throw new StorageProfileError(
          "Storage profiles require browser local storage.",
        );
      }
      return new StorageProfileRepository(store);
    } catch (cause) {
      if (cause instanceof StorageProfileError) throw cause;
      throw new StorageProfileError(
        "Storage profiles require browser local storage.",
      );
    }
  }

  /**
   * Loads the stored profile from the store and parses it.
   * 저장소에서 설정을 읽어 파싱.
   *
   * @returns The parsed `StorageProfile`, or `null` if no profile exists or parsing fails. / 파싱된 `StorageProfile` 또는 설정 부재/파싱 실패 시 `null`.
   */
  load(): StorageProfile | null {
    const encoded = this.store.getItem(this.key);
    if (!encoded) return null;
    try {
      return StorageProfileFactory.parse(JSON.parse(encoded));
    } catch {
      return null;
    }
  }

  /**
   * Parses and saves the given profile to the store.
   * 설정을 파싱하여 저장소에 저장.
   *
   * @param profile - The profile to save. / 저장할 설정.
   * @throws {StorageProfileError} If the profile is invalid and cannot be saved. / 설정이 유효하지 않아 저장 불가 시 발생.
   */
  save(profile: StorageProfile): void {
    const parsed = StorageProfileFactory.parse(profile);
    if (!parsed) {
      throw new StorageProfileError("Cannot save an invalid storage profile.");
    }
    this.store.setItem(this.key, JSON.stringify(parsed));
  }

  /**
   * Removes the stored profile from the store.
   * 저장소에서 설정 제거.
   */
  clear(): void {
    this.store.removeItem(this.key);
  }
}
