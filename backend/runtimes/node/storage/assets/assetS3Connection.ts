import { errorMessage, errorName, errorStatusCode } from "./assetErrorInfo.ts";
import type { S3ClientType, S3Sdk } from "./assetS3Client.ts";
import type { S3ConnectionTestResult } from "./assetStorageTypes.ts";

/**
 * Reads one loose config value as text, defaulting to the empty string.
 * 느슨한 설정 값 하나를 텍스트로 읽며 기본값은 빈 문자열입니다.
 */
export function optionalText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** S3 credentials resolved from environment variables. 환경 변수에서 해석된 S3 자격 증명입니다. */
export interface S3EnvironmentCredentials {
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * Resolves S3 credentials from the environment fallback variables.
 * 환경 변수 폴백에서 S3 자격 증명을 해석합니다.
 */
export function resolveS3Credentials(): S3EnvironmentCredentials | null {
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    };
  }
  if (process.env.RUSTFS_ACCESS_KEY && process.env.RUSTFS_SECRET_KEY) {
    return {
      accessKeyId: process.env.RUSTFS_ACCESS_KEY,
      secretAccessKey: process.env.RUSTFS_SECRET_KEY,
    };
  }
  return null;
}

/**
 * Creates the missing bucket or reports why it stays missing.
 * 누락된 버킷을 생성하거나 왜 누락된 상태로 남는지 보고합니다.
 */
async function handleMissingBucket(
  client: S3ClientType,
  sdk: S3Sdk,
  bucket: string,
  autoCreateAllowed: boolean,
): Promise<S3ConnectionTestResult> {
  if (!autoCreateAllowed) {
    return {
      success: true,
      bucketExists: false,
      message: `Successfully connected to S3 endpoint, but bucket "${bucket}" was not found.`,
    };
  }
  try {
    await client.send(new sdk.CreateBucketCommand({ Bucket: bucket }));
    return {
      success: true,
      bucketExists: true,
      message: `Successfully connected to S3 and automatically created bucket "${bucket}".`,
    };
  } catch (createError: unknown) {
    return {
      success: false,
      bucketExists: false,
      message: `Bucket "${bucket}" does not exist, and auto-creation failed: ${errorMessage(createError)}`,
    };
  }
}

/**
 * Probes bucket access and reports the S3 connection test outcome.
 * 버킷 접근을 확인하고 S3 연결 테스트 결과를 보고합니다.
 */
export async function probeBucketAccess(
  client: S3ClientType,
  sdk: S3Sdk,
  bucket: string,
  autoCreateAllowed: boolean,
): Promise<S3ConnectionTestResult> {
  try {
    await client.send(new sdk.HeadBucketCommand({ Bucket: bucket }));
    return {
      success: true,
      bucketExists: true,
      message: `Successfully connected to S3. Bucket "${bucket}" is accessible.`,
    };
  } catch (headError: unknown) {
    if (
      errorName(headError) === "NotFound" ||
      errorStatusCode(headError) === 404
    ) {
      return handleMissingBucket(client, sdk, bucket, autoCreateAllowed);
    }
    throw headError instanceof Error
      ? headError
      : new Error(String(headError));
  }
}

/**
 * Formats one failed S3 connection attempt into a test result.
 * 실패한 S3 연결 시도를 테스트 결과로 서식화합니다.
 */
export function formatConnectionFailure(
  error: unknown,
): S3ConnectionTestResult {
  let msg = errorMessage(error);
  if (msg.includes("Could not load credentials from any providers")) {
    msg =
      "Could not load S3 credentials. Please check your Access Key ID and Secret Access Key.";
  }
  return {
    success: false,
    bucketExists: false,
    message: `Failed to connect to S3 endpoint: ${msg}`,
  };
}