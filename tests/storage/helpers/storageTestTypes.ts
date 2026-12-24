import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

/**
 * An initialized real `ISqlStorage` instance paired with its teardown callback.
 * 정리 콜백과 함께 초기화된 실제 `ISqlStorage` 인스턴스.
 */
export interface StorageTestHandle<
  TStorage extends ISqlStorage = ISqlStorage,
> {
  /** Driver identifier (e.g. `"sqlite"`, `"postgres"`). 드라이버 식별자(예: `"sqlite"`, `"postgres"`). */
  readonly driverName: string;
  /** Initialized `ISqlStorage` implementation. 초기화된 `ISqlStorage` 구현체. */
  readonly storage: TStorage;
  /**
   * Closes the storage connection and releases any temporary resources.
   * 저장소 연결을 닫고 임시 리소스를 해제한다.
   */
  close(): Promise<void>;
}
