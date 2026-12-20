import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";
import type { RecordDomain } from "./recordFieldReader.ts";

/**
 * Typed RPC surface handed to the domain factory functions so they can issue
 * storage RPCs, batched settings reads, and batched record field reads
 * without capturing the whole storage instance.
 * 도메인 팩토리 함수에 전달되는 타입 지정 RPC 표지로, 전체 저장소 인스턴스를
 * 캡처하지 않고도 저장소 RPC·일괄 설정 읽기·일괄 레코드 필드 읽기를
 * 호출할 수 있게 합니다.
 */
export interface RpcDomainContext {
  /** Invokes one storage RPC projected onto `T`. `T`로 투영된 저장소 RPC 하나를 호출합니다. */
  rpc<T>(
    domain: string,
    method: string,
    args?: StorageRpcWireArg[],
  ): Promise<T>;
  /** Reads setting keys through the batched settings reader. 설정 키를 일괄 설정 리더로 읽습니다. */
  readSettingsBatched<K extends keyof SettingFields>(
    keys: readonly K[],
  ): Promise<Partial<Pick<SettingFields, K>>>;
  /** Reads record fields through the batched record reader. 레코드 필드를 일괄 레코드 리더로 읽습니다. */
  readRecordFields<T extends object>(
    domain: RecordDomain,
    id: string,
    keys: readonly string[],
  ): Promise<T>;
  /** Forgets one cached setting key after a write. 쓰기 후 캐시된 설정 키 하나를 기억에서 삭제합니다. */
  forgetSetting(key: string): void;
  /** Records a revision reported by a mutation result. 변이 결과가 보고한 리비전을 기록합니다. */
  noteRevision(revision: number): void;
}
