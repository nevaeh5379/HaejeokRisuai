import type { z } from "zod";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";
import type { RecordDomain } from "./recordFieldReader.ts";

/**
 * Typed RPC surface handed to the domain factory functions so they can issue
 * storage RPCs, batched settings reads, and batched record field reads
 * without capturing the whole storage instance.
 * 도메인 팩토리 함수에 전달되는 타입 지정 RPC 표지로, 전체 저장소 인스턴스를
 * 캡처하지 않고도 저장소 RPC·일괄 설정 읽기·일괄 레코드 필드 읽기를
 * 호출할 수 있게 함.
 */
export interface RpcDomainContext {
  /** Invokes one storage RPC and validates its result with `schema`. 스키마로 결과를 검증하는 저장소 RPC 하나를 호출함. */
  rpc<T>(
    domain: string,
    method: string,
    schema: z.ZodType<T>,
    args?: StorageRpcWireArg[],
  ): Promise<T>;
  /** Invokes one storage RPC whose return value is ignored. 반환값을 무시하는 저장소 RPC 하나를 호출함. */
  rpcVoid(
    domain: string,
    method: string,
    args?: StorageRpcWireArg[],
  ): Promise<void>;
  /** Invokes one storage RPC returning the raw decoded wire value. 원시 디코딩 와이어 값을 반환하는 저장소 RPC 하나를 호출함. */
  rpcRaw(
    domain: string,
    method: string,
    args?: StorageRpcWireArg[],
  ): Promise<unknown>;
  /** Reads setting keys through the batched settings reader. 설정 키를 일괄 설정 리더로 읽음. */
  readSettingsBatched<K extends keyof SettingFields>(
    keys: readonly K[],
  ): Promise<Partial<Pick<SettingFields, K>>>;
  /** Reads record fields through the batched record reader as a JSON object. 레코드 필드를 일괄 레코드 리더로 JSON 객체 형태로 읽음. */
  readRecordFields(
    domain: RecordDomain,
    id: string,
    keys: readonly string[],
  ): Promise<JsonObject>;
  /** Forgets one cached setting key after a write. 쓰기 후 캐시된 설정 키 하나를 삭제함. */
  forgetSetting(key: string): void;
  /** Records a revision reported by a mutation result. 변이 결과가 보고한 리비전을 기록함. */
  noteRevision(revision: number): void;
}
