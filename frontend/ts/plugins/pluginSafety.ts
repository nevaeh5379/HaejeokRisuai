import { z } from "zod";
import { hasher } from "../util/hash";

const SHARED_TEXT_ENCODER = new TextEncoder();

export interface CheckResult {
  isSafe: boolean;
  errors: PluginSafetyErrors[];
  checkerVersion: number;
  modifiedCode: string;
}

type DangerousNodeType =
  | "CallExpression"
  | "NewExpression"
  | "Identifier"
  | "ThisExpression"
  | "DefaultWarning";
type UserFriendlyRuleAlertKey =
  | "eval"
  | "globalAccess"
  | "thisOutsideClass"
  | "errorInVerification"
  | "storageAccess";

interface BlacklistRule {
  nodeType: DangerousNodeType;
  identifierName?: string;
  message: string;
  userAlertKey: UserFriendlyRuleAlertKey;
}

const SAFETY_BLACKLIST: BlacklistRule[] = [
  {
    nodeType: "CallExpression",
    identifierName: "eval",
    message: 'Usage of "eval()" is forbidden.',
    userAlertKey: "eval",
  },
  {
    nodeType: "NewExpression",
    identifierName: "Function",
    message: 'Usage of "new Function()" is forbidden.',
    userAlertKey: "eval",
  },
  {
    nodeType: "Identifier",
    identifierName: "sessionStorage",
    message: 'Access to "sessionStorage" is forbidden.',
    userAlertKey: "storageAccess",
  },
  {
    nodeType: "Identifier",
    identifierName: "cookieStore",
    message: 'Access to "cookieStore" is forbidden.',
    userAlertKey: "storageAccess",
  },
];

export type PluginSafetyErrors = {
  message: string; //message for developers
  userAlertKey: UserFriendlyRuleAlertKey; //key for user-friendly alert messages
};

// Increment this version if the safety rules change to invalidate the cache
const checkerVersion = 3;

const IDENTIFIER_RENAMES: Record<string, string> = {
  window: "safeGlobalThis",
  global: "safeGlobalThis",
  globalThis: "safeGlobalThis",
  self: "safeGlobalThis",
  top: "safeGlobalThis",
  parent: "safeGlobalThis",
  frames: "safeGlobalThis",
  localStorage: "safeLocalStorage",
  indexedDB: "safeIdbFactory",
  document: "safeDocument",
  Function: "SafeFunction",
  prototype: "safePrototype",
  ownerDocument: "safeOwnerDocument",
  constructor: "safeConstructor",
};

const safetyErrorSchema = z.object({
  message: z.string(),
  userAlertKey: z.enum([
    "eval",
    "globalAccess",
    "thisOutsideClass",
    "errorInVerification",
    "storageAccess",
  ]),
});

const checkResultSchema = z.object({
  isSafe: z.boolean(),
  errors: z.array(safetyErrorSchema),
  checkerVersion: z.number(),
  modifiedCode: z.string(),
});

/**
 * Validates a cached {@link CheckResult} at the storage boundary.
 * 저장소 경계에서 캐시된 {@link CheckResult}를 검증합니다.
 *
 * @param value - Runtime value to parse. 파싱할 런타임 값입니다.
 * @returns Parsed check result, or `null`. 파싱된 검사 결과이거나 `null`입니다.
 */
function parseCachedCheckResult(value: unknown): CheckResult | null {
  const parsed = checkResultSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Removes a safety cache entry, ignoring storage failures.
 * 저장소 실패를 무시하고 안전성 캐시 항목을 제거합니다.
 *
 * @param key - Cache key to remove. 제거할 캐시 키입니다.
 */
function removeSafetyCacheEntry(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    return;
  }
}

/**
 * Reads a cached safety result for a code hash, when still current.
 * 현재 버전인 경우 코드 해시의 캐시된 안전성 결과를 읽습니다.
 *
 * @param cacheKey - Cache key. 캐시 키입니다.
 * @returns Cached result, or `null` when absent or stale. 캐시된 결과이거나,
 * 없거나 오래되었으면 `null`입니다.
 */
function readSafetyCache(cacheKey: string): CheckResult | null {
  let cachedResult: string | null;
  try {
    cachedResult = localStorage.getItem(cacheKey);
  } catch {
    return null;
  }
  if (!cachedResult) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(cachedResult);
  } catch {
    removeSafetyCacheEntry(cacheKey);
    return null;
  }
  const result = parseCachedCheckResult(parsed);
  if (result && result.checkerVersion === checkerVersion) return result;
  removeSafetyCacheEntry(cacheKey);
  return null;
}

/**
 * Writes a safety result to the cache, purging stale entries on failure.
 * 실패하면 오래된 항목을 정리하고 안전성 결과를 캐시에 씁니다.
 *
 * @param cacheKey - Cache key. 캐시 키입니다.
 * @param result - Result to store. 저장할 결과입니다.
 */
function writeSafetyCache(cacheKey: string, result: CheckResult): void {
  try {
    localStorage.setItem(cacheKey, JSON.stringify(result));
  } catch {
    purgeSafetyCache(cacheKey);
    try {
      localStorage.setItem(cacheKey, JSON.stringify(result));
    } catch {
      return;
    }
  }
}

function purgeSafetyCache(keepKey?: string) {
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith("safety-") && key !== keepKey) toRemove.push(key);
    }
    for (const key of toRemove) localStorage.removeItem(key);
  } catch {
    return;
  }
}

/**
 * Records a blacklist violation for a node type and identifier name.
 * 노드 유형과 식별자 이름에 대한 블랙리스트 위반을 기록합니다.
 *
 * @param type - Dangerous node type. 위험한 노드 유형입니다.
 * @param name - Identifier name, when known. 식별자 이름이 있으면 그 이름입니다.
 * @param errors - Error collection to append to. 오류를 추가할 컬렉션입니다.
 */
function validateNode(
  type: DangerousNodeType,
  name: string | undefined,
  errors: PluginSafetyErrors[],
) {
  const rule = SAFETY_BLACKLIST.find(
    (r) => r.nodeType === type && r.identifierName === name,
  );
  if (rule) {
    errors.push({
      message: rule.message,
      userAlertKey: rule.userAlertKey,
    });
  }
}

/**
 * Parses and rewrites plugin code, collecting safety violations.
 * 플러그인 코드를 파싱하고 다시 쓰며 안전성 위반을 수집합니다.
 *
 * @param code - Source code to transform. 변환할 소스 코드입니다.
 * @param errors - Error collection to append to. 오류를 추가할 컬렉션입니다.
 * @returns Rewritten source code. 다시 쓰인 소스 코드입니다.
 */
async function transformPluginCode(
  code: string,
  errors: PluginSafetyErrors[],
): Promise<string> {
  const [acorn, walk] = await Promise.all([
    import("acorn"),
    import("acorn-walk"),
  ]);
  const ast = acorn.parse(code, { ecmaVersion: "latest" });
  walk.ancestor(ast, {
    CallExpression(node) {
      if (node.callee.type === "Identifier") {
        validateNode("CallExpression", node.callee.name, errors);
      }
    },
    NewExpression(node) {
      if (node.callee.type === "Identifier") {
        validateNode("NewExpression", node.callee.name, errors);
      }
    },
    Identifier(node) {
      const renamed = IDENTIFIER_RENAMES[node.name];
      if (renamed) {
        node.name = renamed;
        return;
      }
      const isTarget = SAFETY_BLACKLIST.some(
        (r) => r.nodeType === "Identifier" && r.identifierName === node.name,
      );
      if (!isTarget) return;
      validateNode("Identifier", node.name, errors);
    },
  });
  const { generate } = await import("astring");
  return generate(ast);
}

export async function checkCodeSafety(code: string): Promise<CheckResult> {
  const errors: PluginSafetyErrors[] = [];
  const hashedCode = await hasher(SHARED_TEXT_ENCODER.encode(code));
  const cacheKey = `safety-${hashedCode}`;
  const cached = readSafetyCache(cacheKey);
  if (cached) return cached;

  let modifiedCode: string;
  try {
    modifiedCode = await transformPluginCode(code, errors);
  } catch (err) {
    // Handles syntax errors or import errors
    return {
      isSafe: false,
      errors: [
        {
          message: `Error during code verification: ${err instanceof Error ? err.message : String(err)}`,
          userAlertKey: "errorInVerification",
        },
      ],
      checkerVersion,
      modifiedCode: code,
    };
  }

  errors.push({
    message:
      "Code passed safety checks but may still be unsafe due to limitations in static analysis.",
    userAlertKey: "errorInVerification",
  });

  const result: CheckResult = {
    isSafe: errors.length === 0,
    errors,
    checkerVersion,
    modifiedCode,
  };
  writeSafetyCache(cacheKey, result);
  return result;
}
