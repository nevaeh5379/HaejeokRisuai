class PostgresRevisionConflictError extends Error {
  readonly revision: number;
  readonly currentRevision: number;
  constructor(revision = 0) {
    super("PostgreSQL storage revision conflict");
    this.name = "PostgresRevisionConflictError";
    this.revision = revision;
    this.currentRevision = revision;
  }
}

class PostgresPayloadError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "PostgresPayloadError";
  }
}

// 공통 에러 타입 (구현체 무관 및 server.cjs 핸들러 호환)
class StorageRevisionConflictError extends PostgresRevisionConflictError {
  constructor(revision?: number, message = "Storage revision conflict") {
    super(revision);
    this.message = message;
    this.name = "StorageRevisionConflictError";
  }
}

class StoragePayloadError extends PostgresPayloadError {
  constructor(message?: string) {
    super(message);
    this.name = "StoragePayloadError";
  }
}

export {
  PostgresRevisionConflictError,
  PostgresPayloadError,
  StorageRevisionConflictError,
  StoragePayloadError,
};
