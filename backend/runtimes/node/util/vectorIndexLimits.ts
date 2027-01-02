const MAX_INDEXES = 32;
const MAX_VECTORS_PER_INDEX = 100000;
const MAX_DIMENSIONS = 8192;
const FLOAT_BYTES = 4;
const MAX_INDEX_ID_LENGTH = 2048;
const MAX_REVISION_LENGTH = 256;

function readLimitMb(
  name: string,
  fallbackMb: number,
  minMb: number,
  maxMb: number,
): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallbackMb;
  return Math.min(Math.max(parsed, minMb), maxMb);
}

const MAX_INDEX_MEMORY_MB = readLimitMb(
  "HAEJEOK_VECTOR_INDEX_MAX_MB",
  128,
  8,
  4096,
);
const MAX_TOTAL_MEMORY_MB = Math.max(
  MAX_INDEX_MEMORY_MB,
  readLimitMb("HAEJEOK_VECTOR_INDEX_TOTAL_MAX_MB", 256, 8, 4096),
);
const MAX_FLOATS_PER_INDEX = Math.floor(
  (MAX_INDEX_MEMORY_MB * 1024 * 1024) / FLOAT_BYTES,
);
const MAX_TOTAL_FLOATS = Math.floor(
  (MAX_TOTAL_MEMORY_MB * 1024 * 1024) / FLOAT_BYTES,
);
const MAX_PERSIST_DISK_BYTES =
  readLimitMb("HAEJEOK_VECTOR_INDEX_DISK_MAX_MB", 2048, 64, 65536) * 1024 * 1024;

export {
  FLOAT_BYTES,
  MAX_DIMENSIONS,
  MAX_FLOATS_PER_INDEX,
  MAX_INDEXES,
  MAX_INDEX_ID_LENGTH,
  MAX_PERSIST_DISK_BYTES,
  MAX_REVISION_LENGTH,
  MAX_TOTAL_FLOATS,
  MAX_VECTORS_PER_INDEX,
};