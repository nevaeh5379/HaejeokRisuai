import type { LuaFactory as LuaFactoryType } from "wasmoon";
import { Mutex } from "../../util/mutex";
import type { ScriptingEngineState } from "./types";

let luaFactory: LuaFactoryType | null = null;
let luaFactoryPromise: Promise<void> | null = null;
let idleCleanupTimer: ReturnType<typeof setTimeout> | null = null;
const LUA_IDLE_DISPOSE_MS = 5_000;

/**
 * Deletes configurable Emscripten debug getter stubs added to `globalThis`
 * during Wasmoon initialization. Without removing them, their closures retain
 * the entire 16 MB WASM `ArrayBuffer` on `window` even after Lua engines close.
 * Wasmoon 초기화 중 `globalThis`에 등록되는 Emscripten 디버그 getter 스텁을
 * 제거함. 이를 지우지 않으면 클로저가 Lua 엔진 종료 후에도 16 MB WASM
 * `ArrayBuffer` 전체를 `window`에 영구 고정함.
 *
 * @param baselineKeys - Property names present on `globalThis` before init. 초기화 전 `globalThis`에 존재하던 속성 이름 집합.
 */
function stripEmscriptenGlobalLeakStubs(
  baselineKeys: ReadonlySet<string>,
): void {
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (baselineKeys.has(key)) continue;
    const desc = Object.getOwnPropertyDescriptor(globalThis, key);
    if (desc?.configurable && typeof desc.get === "function") {
      Reflect.deleteProperty(globalThis, key);
    }
  }
}

export const ScriptingSafeIds = new Set<string>();
export const ScriptingEditDisplayIds = new Set<string>();
export const ScriptingLowLevelIds = new Set<string>();
export const ScriptingEngines = new Map<string, ScriptingEngineState>();

/**
 * Returns the initialized Wasmoon LuaFactory instance.
 * 초기화된 Wasmoon LuaFactory 인스턴스를 반환함.
 */
export function getLuaFactory(): LuaFactoryType {
  if (!luaFactory) throw new Error("Lua factory is not initialized");
  return luaFactory;
}

/**
 * Creates a Wasmoon LuaFactory and mounts bundled Lua libraries such as json.lua.
 * Wasmoon LuaFactory를 생성하고 json.lua 같은 번들 Lua 라이브러리를 마운트함.
 */
async function makeLuaFactory() {
  const baselineGlobalKeys = new Set(Object.getOwnPropertyNames(globalThis));
  const { LuaFactory } = await import("wasmoon");
  const _luaFactory = new LuaFactory();
  async function mountFile(name: string) {
    let code = "";
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch("/lua/" + name);
        if (res.status >= 200 && res.status < 300) {
          code = await res.text();
          break;
        }
      } catch {
        // Retry fetching the bundled Lua library a limited number of times.
      }
    }

    await _luaFactory.mountFile(name, code);
  }

  await mountFile("json.lua");
  stripEmscriptenGlobalLeakStubs(baselineGlobalKeys);
  luaFactory = _luaFactory;
}

/**
 * Lazily initializes the shared LuaFactory once across concurrent callers.
 * 동시 호출 간에 공유 LuaFactory를 한 번만 지연 초기화함.
 */
export async function ensureLuaFactory() {
  if (luaFactory) return;

  if (luaFactoryPromise) {
    try {
      await luaFactoryPromise;
    } catch {
      luaFactoryPromise = null;
    }
    return;
  }

  try {
    luaFactoryPromise = makeLuaFactory();
    await luaFactoryPromise;
  } finally {
    luaFactoryPromise = null;
  }
}

/**
 * Clears transient per-run execution fields from a scripting engine state.
 * 스크립팅 엔진 상태에서 단일 실행에 종속된 임시 컨텍스트 필드를 비움.
 */
export function releaseScriptingExecutionContext(
  engineState: ScriptingEngineState,
) {
  engineState.activeMode = undefined;
  engineState.char = undefined;
  engineState.chat = undefined;
  engineState.chatTarget = undefined;
  engineState.authorNote = undefined;
  engineState.authorNoteRaw = undefined;
  engineState.triggerId = undefined;
  engineState.setVar = undefined;
  engineState.getVar = undefined;
  engineState.messagesMutated = false;
  engineState.stopSending = false;
  engineState.sandboxOwnerModuleId = undefined;
  engineState.sandboxGroupId = undefined;
  engineState.sandboxInstanceId = undefined;
  engineState.sandboxModuleIds = undefined;
  engineState.preloadedModuleLoreSources = undefined;
}

/**
 * Releases execution context and closes the underlying Lua runtime.
 * 실행 컨텍스트를 해제하고 내부 Lua 런타임을 종료함.
 */
export function disposeScriptingEngineState(engineState: ScriptingEngineState) {
  releaseScriptingExecutionContext(engineState);
  engineState.executionToken = undefined;
  engineState.code = undefined;
  engineState.cachedCallables?.clear();
  try {
    engineState.engine?.global.close();
    engineState.engine = undefined;
  } catch (error) {
    console.warn("Failed to dispose scripting engine state", error);
  }
}

/**
 * Cancels any pending idle Lua VM disposal timer.
 * 예약된 유휴 Lua VM 정리 타이머를 취소함.
 */
function cancelIdleLuaCleanup(): void {
  if (idleCleanupTimer !== null) {
    clearTimeout(idleCleanupTimer);
    idleCleanupTimer = null;
  }
}

/**
 * Disposes all idle Lua engines and releases the WASM factory after an idle
 * period so the 16 MB Wasmoon linear memory is not retained while reading.
 * 읽기 중 16 MB Wasmoon 선형 메모리가 점유되지 않도록 유휴 시간이 지나면
 * 모든 유휴 Lua 엔진을 정리하고 WASM 팩토리를 해제함.
 */
export function scheduleIdleLuaCleanup(): void {
  cancelIdleLuaCleanup();
  idleCleanupTimer = setTimeout(() => {
    idleCleanupTimer = null;
    let hasActive = false;
    for (const [key, state] of ScriptingEngines) {
      if (state.activeRuns > 0) {
        hasActive = true;
        continue;
      }
      ScriptingEngines.delete(key);
      disposeScriptingEngineState(state);
    }
    if (!hasActive && ScriptingEngines.size === 0 && !luaFactoryPromise) {
      luaFactory = null;
    }
  }, LUA_IDLE_DISPOSE_MS);
}

/**
 * Evicts idle scripting engine instances beyond the configured memory cap.
 * 설정된 메모리 상한을 초과하는 유휴 스크립팅 엔진 인스턴스를 정리함.
 *
 * @param maxEntries - Maximum retained engine instances. 유지할 최대 엔진 인스턴스 수.
 */
export function trimScriptingEngines(maxEntries = 8) {
  if (ScriptingEngines.size <= maxEntries) return;

  for (const [key, engineState] of ScriptingEngines) {
    if (ScriptingEngines.size <= maxEntries) break;
    if (engineState.activeRuns > 0) continue;
    ScriptingEngines.delete(key);
    disposeScriptingEngineState(engineState);
  }
}

const MAX_LUA_HASH_CACHE_ENTRIES = 128;
const luaCodeHashCache = new Map<string, string>();

/**
 * Computes a fast, lightweight FNV-1a 32-bit fingerprint for a Lua script,
 * memoized in a bounded cache to avoid rehashing identical scripts per message.
 * Lua 스크립트에 대한 경량 FNV-1a 32비트 지문을 계산하며, 메시지마다 동일
 * 스크립트를 재해싱하지 않도록 상한 캐시에 메모이제이션함.
 */
function hashLuaCode(code: string): string {
  const cached = luaCodeHashCache.get(code);
  if (cached !== undefined) return cached;
  let hash = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const digest = `${code.length.toString(36)}:${(hash >>> 0).toString(36)}`;
  if (luaCodeHashCache.size >= MAX_LUA_HASH_CACHE_ENTRIES) {
    const oldest = luaCodeHashCache.keys().next().value;
    if (oldest !== undefined) luaCodeHashCache.delete(oldest);
  }
  luaCodeHashCache.set(code, digest);
  return digest;
}

/**
 * Builds the engine pool key prefix for a script and its sandbox scope.
 * Mode is intentionally excluded so one VM is reused across edit/trigger modes.
 * 스크립트와 샌드박스 범위에 대한 엔진 풀 키 접두사를 생성함.
 * 편집/트리거 모드 간에 단일 VM을 재사용하도록 모드는 의도적으로 제외함.
 *
 * @param scope - Script scope identifiers. 스크립트 범위 식별자.
 * @returns Sandbox key prefix. 샌드박스 키 접두사.
 */
function buildSandboxKey(scope: {
  codeKey: string;
  sourceModuleId?: string;
  sandboxOwnerModuleId?: string;
  sandboxGroupId?: string;
}): string {
  if (scope.sandboxGroupId) {
    return `group:${scope.sandboxGroupId}:${scope.sourceModuleId ?? "unknown"}:${scope.codeKey}`;
  }
  if (scope.sandboxOwnerModuleId) {
    return `module:${scope.sourceModuleId ?? "unknown"}:${scope.sandboxOwnerModuleId}:${scope.codeKey}`;
  }
  if (scope.sourceModuleId) {
    return `module:${scope.sourceModuleId}:${scope.codeKey}`;
  }
  return scope.codeKey;
}

/**
 * Acquires or creates a pooled Lua engine state keyed by sandbox/module scope and script fingerprint.
 * 샌드박스/모듈 범위와 스크립트 지문을 키로 사용하여 풀링된 Lua 엔진 상태를 가져오거나 생성함.
 *
 * @param maxEntries - Maximum retained engine instances. 유지할 최대 엔진 인스턴스 수.
 */
export function acquireScriptingEngineState(
  _mode: string,
  code: string,
  ...scope: [
    sourceModuleId?: string,
    sandboxOwnerModuleId?: string,
    sandboxGroupId?: string,
    maxEntries?: number,
  ]
): ScriptingEngineState {
  const [
    sourceModuleId,
    sandboxOwnerModuleId,
    sandboxGroupId,
    maxEntries = 8,
  ] = scope;
  const codeKey = hashLuaCode(code);
  const sandboxKey = buildSandboxKey({
    codeKey,
    sourceModuleId,
    sandboxOwnerModuleId,
    sandboxGroupId,
  });
  const key = `lua:${sandboxKey}`;
  const existingState = ScriptingEngines.get(key);
  let engineState: ScriptingEngineState;
  if (existingState) {
    engineState = existingState;
    ScriptingEngines.delete(key);
    ScriptingEngines.set(key, engineState);
  } else {
    engineState = {
      mutex: new Mutex(),
      activeRuns: 0,
    };
    ScriptingEngines.set(key, engineState);
  }
  cancelIdleLuaCleanup();
  engineState.activeRuns += 1;
  trimScriptingEngines(maxEntries);
  return engineState;
}
