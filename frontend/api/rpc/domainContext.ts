import type { z } from "zod";
import type { StorageRpcResult } from "../../../shared/protocol/src/storageRpc.ts";
import type { StorageRpcArgs } from "../storageRpcWebSocket.ts";

/**
 * Typed RPC surface handed to the domain factory functions so they can issue
 * storage RPCs without capturing the whole storage instance.
 * 도메인 팩토리 함수에 전달되는 타입 지정 RPC 표지로, 전체 저장소 인스턴스를
 * 캡처하지 않고도 저장소 RPC를 호출할 수 있게 함.
 */
export interface RpcDomainContext {
  /** Invokes one storage RPC and validates its result with `schema`. 스키마로 결과를 검증하는 저장소 RPC 하나를 호출함. */
  rpc<T>(
    domain: string,
    method: string,
    schema: z.ZodType<T>,
    args?: StorageRpcArgs,
  ): Promise<T>;
  /** Invokes one storage RPC whose return value is ignored. 반환값을 무시하는 저장소 RPC 하나를 호출함. */
  rpcVoid(
    domain: string,
    method: string,
    args?: StorageRpcArgs,
  ): Promise<void>;
  /** Invokes one storage RPC returning the raw decoded wire value. 원시 디코딩 와이어 값을 반환하는 저장소 RPC 하나를 호출함. */
  rpcRaw(
    domain: string,
    method: string,
    args?: StorageRpcArgs,
  ): Promise<StorageRpcResult>;
  /** Records a revision reported by a mutation result. 변이 결과가 보고한 리비전을 기록함. */
  noteRevision(revision: number): void;
}
