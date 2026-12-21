import { LuaFactory } from "wasmoon";
import { Mutex } from "../../util/mutex";
import type { ScriptingEngineState } from "./types";

let luaFactory: LuaFactory | null = null;
let luaFactoryPromise: Promise<void> | null = null;

export const ScriptingSafeIds = new Set<string>();
export const ScriptingEditDisplayIds = new Set<string>();
export const ScriptingLowLevelIds = new Set<string>();
export const ScriptingEngines = new Map<string, ScriptingEngineState>();

/**
 * Returns the initialized Wasmoon LuaFactory instance.
 * 초기화된 Wasmoon LuaFactory 인스턴스를 반환합니다.
 */
export function getLuaFactory(): LuaFactory {
  if (!luaFactory) throw new Error("Lua factory is not initialized");
  return luaFactory;
}

/**
 * Creates a Wasmoon LuaFactory and mounts bundled Lua libraries such as json.lua.
 * Wasmoon LuaFactory를 생성하고 json.lua 같은 번들 Lua 라이브러리를 마운트합니다.
 */
async function makeLuaFactory() {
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
  luaFactory = _luaFactory;
}

/**
 * Lazily initializes the shared LuaFactory once across concurrent callers.
 * 동시 호출 간에 공유 LuaFactory를 한 번만 지연 초기화합니다.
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
 * 스크립팅 엔진 상태에서 단일 실행에 종속된 임시 컨텍스트 필드를 비웁니다.
 */
export function releaseScriptingExecutionContext(
  engineState: ScriptingEngineState,
) {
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
}

/**
 * Releases execution context and closes the underlying Lua runtime.
 * 실행 컨텍스트를 해제하고 내부 Lua 런타임을 종료합니다.
 */
export function disposeScriptingEngineState(engineState: ScriptingEngineState) {
  releaseScriptingExecutionContext(engineState);
  engineState.executionToken = undefined;
  engineState.code = undefined;
  try {
    engineState.engine?.global.close();
    engineState.engine = undefined;
  } catch (error) {
    console.warn("Failed to dispose scripting engine state", error);
  }
}

/**
 * Evicts idle scripting engine instances beyond the configured memory cap.
 * 설정된 메모리 상한을 초과하는 유휴 스크립팅 엔진 인스턴스를 정리합니다.
 *
 * @param maxEntries - Maximum retained engine instances. 유지할 최대 엔진 인스턴스 수입니다.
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

/**
 * Computes a fast, lightweight FNV-1a 32-bit fingerprint for a Lua script.
 * Lua 스크립트에 대한 빠르고 경량화된 FNV-1a 32비트 지문을 계산합니다.
 */
function hashLuaCode(code: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${code.length.toString(36)}:${(hash >>> 0).toString(36)}`;
}

/**
 * Builds the engine pool key prefix for a script and its sandbox scope.
 * 스크립트와 샌드박스 범위에 대한 엔진 풀 키 접두사를 생성합니다.
 *
 * @param scope - Script scope identifiers. 스크립트 범위 식별자입니다.
 * @returns Sandbox key prefix. 샌드박스 키 접두사입니다.
 */
function buildSandboxKey(scope: {
  mode: string;
  codeKey: string;
  sourceModuleId?: string;
  sandboxOwnerModuleId?: string;
  sandboxGroupId?: string;
}): string {
  if (scope.sandboxGroupId) {
    return `${scope.mode}:group:${scope.sandboxGroupId}:${scope.sourceModuleId ?? "unknown"}:${scope.codeKey}`;
  }
  if (scope.sandboxOwnerModuleId) {
    return `${scope.mode}:module:${scope.sourceModuleId ?? "unknown"}:${scope.sandboxOwnerModuleId}:${scope.codeKey}`;
  }
  if (scope.sourceModuleId) {
    return `${scope.mode}:module:${scope.sourceModuleId}:${scope.codeKey}`;
  }
  return `${scope.mode}:${scope.codeKey}`;
}

/**
 * Acquires or creates a pooled Lua engine state keyed by mode, sandbox/module scope, and script fingerprint.
 * 실행 모드, 샌드박스/모듈 범위, 스크립트 지문을 키로 사용하여 풀링된 Lua 엔진 상태를 가져오거나 생성합니다.
 *
 * @param maxEntries - Maximum retained engine instances. 유지할 최대 엔진 인스턴스 수입니다.
 */
export function acquireScriptingEngineState(
  mode: string,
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
    mode,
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
  engineState.activeRuns += 1;
  trimScriptingEngines(maxEntries);
  return engineState;
}
