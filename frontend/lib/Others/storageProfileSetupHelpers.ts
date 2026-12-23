import {
  StorageProfileFactory,
  StorageProfileRepository,
  type RemoteStorageProfile,
} from "src/ts/storage/runtime/storageProfile";
import {
  connectRemoteStorageProfile,
  getCurrentStorageProfilePlatform,
} from "src/ts/storage/runtime/storageProfileConnection";
import { createRemoteNodeApiClient } from "src/ts/storage/runtime/nodeApiClient";

const RECOVERY_PROBE_TIMEOUT_MS = 8_000;

/**
 * Probes the given remote storage profile with a bounded capabilities request.
 * 제한된 capabilities 요청으로 지정된 원격 저장소 프로필을 확인함.
 *
 * @param profile - Remote storage profile to check. 확인할 원격 저장소 프로필.
 */
export async function probeRemoteStorageProfile(
  profile: RemoteStorageProfile,
): Promise<void> {
  const client = await createRemoteNodeApiClient(
    profile,
    getCurrentStorageProfilePlatform(),
  );
  await client.getCapabilities(undefined, RECOVERY_PROBE_TIMEOUT_MS);
}

/**
 * Persists the local storage profile and reloads the app into local mode.
 * 로컬 저장소 프로필을 저장하고 앱을 로컬 모드로 다시 불러옴.
 */
export function switchToLocalStorageProfile(): void {
  StorageProfileRepository.default().save(StorageProfileFactory.local());
  location.reload();
}

/**
 * Verifies and authenticates a remote server, saves its profile, and reloads.
 * 원격 서버 연결 및 인증을 검증한 뒤 프로필을 저장하고 앱을 다시 불러옴.
 *
 * @param options - Server URL, HTTP opt-in, optional password, and page protocol. 서버 주소, HTTP 허용 여부, 선택적 비밀번호, 페이지 프로토콜.
 */
export async function connectAndSaveRemoteStorageProfile(options: {
  baseUrl: string;
  allowInsecureHttp: boolean;
  password: string;
  pageProtocol: string;
}): Promise<void> {
  const { profile } = await connectRemoteStorageProfile(options);
  StorageProfileRepository.default().save(profile);
  location.reload();
}
