import type { Rule } from "eslint";
import ts from "typescript";

interface TsParserServices {
  program?: ts.Program;
  esTreeNodeToTSNodeMap?: {
    get(node: object): ts.Node | undefined;
  };
}

interface UnionFlags {
  hasString: boolean;
  hasNumber: boolean;
  hasBoolean: boolean;
  hasTrue: boolean;
  hasFalse: boolean;
  hasSelfContainer: boolean;
}

const DISGUISED_JSON_MESSAGE =
  "Do not define a recursive catch-all JSON value type or `z.lazy` JSON union under a new alias. " +
  "Define concrete domain schemas or use honest `unknown` inside a `**/boundaries/**` module.";

/** Extracts TypeScript parser services when type information is available. 타입 정보가 있을 때 TypeScript 파서 서비스를 추출한다. */
function readParserServices(context: Rule.RuleContext): TsParserServices | null {
  const services: TsParserServices | undefined =
    context.sourceCode.parserServices;
  if (!services?.program || !services.esTreeNodeToTSNodeMap) return null;
  if (typeof services.program.getTypeChecker !== "function") return null;
  if (typeof services.esTreeNodeToTSNodeMap.get !== "function") return null;
  return services;
}

/** Checks whether `candidate` equals `target` or directly contains `target` in a union. `candidate`가 `target`과 같거나 유니온 구성원으로 포함하는지 확인한다. */
function typeReferencesTarget(
  candidate: ts.Type | undefined,
  target: ts.Type,
): boolean {
  if (!candidate) return false;
  if (candidate === target) return true;
  if (candidate.isUnion()) {
    return candidate.types.some((member) => member === target);
  }
  return false;
}

/** Checks whether an object union constituent is a self-referencing array or string-index container. 객체 유니온 구성원이 자기 참조 배열 또는 문자열 인덱스 컨테이너인지 확인한다. */
function isSelfReferencingContainer(
  member: ts.Type,
  rootUnion: ts.Type,
  checker: ts.TypeChecker,
): boolean {
  if ((member.flags & ts.TypeFlags.Object) === 0) return false;
  const numberIndex = checker.getIndexTypeOfType(member, ts.IndexKind.Number);
  if (typeReferencesTarget(numberIndex, rootUnion)) return true;
  const stringIndex = checker.getIndexTypeOfType(member, ts.IndexKind.String);
  return typeReferencesTarget(stringIndex, rootUnion);
}

/** Updates primitive and recursive-container flags for one union member. 단일 유니온 구성원에 대해 원시 타입 및 재귀 컨테이너 플래그를 갱신한다. */
function recordUnionMember(
  member: ts.Type,
  rootUnion: ts.Type,
  checker: ts.TypeChecker,
  flags: UnionFlags,
): void {
  if ((member.flags & ts.TypeFlags.String) !== 0) flags.hasString = true;
  if ((member.flags & ts.TypeFlags.Number) !== 0) flags.hasNumber = true;
  if ((member.flags & ts.TypeFlags.Boolean) !== 0) flags.hasBoolean = true;
  if ((member.flags & ts.TypeFlags.BooleanLiteral) !== 0) {
    const text = checker.typeToString(member);
    if (text === "true") flags.hasTrue = true;
    if (text === "false") flags.hasFalse = true;
  }
  if (isSelfReferencingContainer(member, rootUnion, checker)) {
    flags.hasSelfContainer = true;
  }
}

/** Returns true when `type` is a recursive catch-all JSON value union (`string | number | boolean | ... | T[] | { [k: string]: T }`). `type`이 재귀 만능 JSON 값 유니온인지 반환한다. */
function isDisguisedJsonValueType(
  type: ts.Type,
  checker: ts.TypeChecker,
): boolean {
  if (!type.isUnion()) return false;
  const flags: UnionFlags = {
    hasString: false,
    hasNumber: false,
    hasBoolean: false,
    hasTrue: false,
    hasFalse: false,
    hasSelfContainer: false,
  };
  for (const member of type.types) {
    recordUnionMember(member, type, checker, flags);
  }
  const hasFullBoolean = flags.hasBoolean || (flags.hasTrue && flags.hasFalse);
  return (
    flags.hasString &&
    flags.hasNumber &&
    hasFullBoolean &&
    flags.hasSelfContainer
  );
}

/** Reads the `type` tag of an arbitrary ESTree AST node. 임의의 ESTree AST 노드의 `type` 태그를 읽는다. */
function nodeType(node: unknown): string | null {
  if (!node || typeof node !== "object" || !("type" in node)) return null;
  return typeof node.type === "string" ? node.type : null;
}

/** Reads a named property from an ESTree AST node object. ESTree AST 노드 객체에서 지정된 속성을 읽는다. */
function prop(node: unknown, key: string): unknown {
  if (!node || typeof node !== "object") return undefined;
  for (const [entryKey, value] of Object.entries(node)) {
    if (entryKey === key) return value;
  }
  return undefined;
}

/** Returns true when `node` is a `z.<method>(...)` call expression. `node`가 `z.<method>(...)` 호출식인지 반환한다. */
function isZodMethodCall(node: unknown, method: string): boolean {
  if (nodeType(node) !== "CallExpression") return false;
  const callee = prop(node, "callee");
  if (nodeType(callee) !== "MemberExpression") return false;
  const obj = prop(callee, "object");
  const property = prop(callee, "property");
  return (
    nodeType(obj) === "Identifier" &&
    prop(obj, "name") === "z" &&
    nodeType(property) === "Identifier" &&
    prop(property, "name") === method
  );
}

/** Finds a `z.<method>(...)` call directly or wrapped in chained calls (e.g. `.nullable()`). 직접 호출 또는 메서드 체이닝(`.nullable()` 등) 내부의 `z.<method>(...)` 호출을 찾는다. */
function unwrapRootZodMethod(node: unknown): string | null {
  let current: unknown = node;
  while (nodeType(current) === "CallExpression") {
    const callee = prop(current, "callee");
    if (nodeType(callee) !== "MemberExpression") return null;
    const obj = prop(callee, "object");
    const property = prop(callee, "property");
    if (nodeType(obj) === "Identifier" && prop(obj, "name") === "z") {
      const name = prop(property, "name");
      return typeof name === "string" ? name : null;
    }
    current = obj;
  }
  return null;
}

/** Collects root Zod method names inside `z.union([...])`, or returns `null`. `z.union([...])` 내부의 루트 Zod 메서드 이름을 수집하거나 `null`을 반환한다. */
function collectUnionZodMethods(unionCall: unknown): Set<string> | null {
  if (!isZodMethodCall(unionCall, "union")) return null;
  const args = prop(unionCall, "arguments");
  if (!Array.isArray(args) || args.length === 0) return null;
  const first = args[0];
  if (nodeType(first) !== "ArrayExpression") return null;
  const elements = prop(first, "elements");
  if (!Array.isArray(elements)) return null;
  const methods = new Set<string>();
  for (const elem of elements) {
    const method = unwrapRootZodMethod(elem);
    if (method) methods.add(method);
  }
  return methods;
}

/** Checks whether a `z.union([...])` call constructs a disguised JSON value union. `z.union([...])` 호출이 위장 JSON 값 유니온을 구성하는지 확인한다. */
function isDisguisedZodUnion(unionCall: unknown): boolean {
  const methods = collectUnionZodMethods(unionCall);
  if (!methods) return false;
  const hasPrimitives =
    methods.has("string") && methods.has("number") && methods.has("boolean");
  const hasContainer = methods.has("array") || methods.has("record");
  return hasPrimitives && hasContainer;
}

/** Extracts the returned expression from a `z.lazy(() => ...)` callback. `z.lazy(() => ...)` 콜백에서 반환 표현식을 추출한다. */
function extractLazyCallbackReturn(lazyCall: unknown): unknown {
  const args = prop(lazyCall, "arguments");
  if (!Array.isArray(args) || args.length === 0) return undefined;
  const cb = args[0];
  const cbType = nodeType(cb);
  if (cbType !== "ArrowFunctionExpression" && cbType !== "FunctionExpression") {
    return undefined;
  }
  const body = prop(cb, "body");
  if (nodeType(body) !== "BlockStatement") return body;
  const statements = prop(body, "body");
  if (!Array.isArray(statements)) return undefined;
  for (const stmt of statements) {
    if (nodeType(stmt) === "ReturnStatement") return prop(stmt, "argument");
  }
  return undefined;
}

/** Checks whether an AST subtree contains a type reference to `aliasName`. AST 하위 트리에 `aliasName` 타입 참조가 포함되어 있는지 확인한다. */
function astReferencesAlias(node: unknown, aliasName: string): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) {
    return node.some((item) => astReferencesAlias(item, aliasName));
  }
  if (nodeType(node) === "TSTypeReference") {
    const typeName = prop(node, "typeName");
    if (
      nodeType(typeName) === "Identifier" &&
      prop(typeName, "name") === aliasName
    ) {
      return true;
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    if (astReferencesAlias(value, aliasName)) return true;
  }
  return false;
}

/** Checks whether one AST union member is a self-referencing container for `aliasName`. 단일 AST 유니온 구성원이 `aliasName`의 자기 참조 컨테이너인지 확인한다. */
function isAstSelfContainer(member: unknown, aliasName: string): boolean {
  const t = nodeType(member);
  const isContainer =
    t === "TSArrayType" || t === "TSTypeLiteral" || t === "TSTypeReference";
  return isContainer && astReferencesAlias(member, aliasName);
}

/** AST-only fallback for non-type-checked files (e.g. tests). 타입 검사가 비활성화된 파일(테스트 등)용 AST 폴백 검사. */
function isDisguisedJsonAliasAst(aliasNode: unknown): boolean {
  const aliasName = prop(prop(aliasNode, "id"), "name");
  const annotation = prop(aliasNode, "typeAnnotation");
  if (typeof aliasName !== "string" || nodeType(annotation) !== "TSUnionType") {
    return false;
  }
  const types = prop(annotation, "types");
  if (!Array.isArray(types)) return false;

  const tags = new Set<string>();
  let hasSelfContainer = false;
  for (const member of types) {
    const t = nodeType(member);
    if (t) tags.add(t);
    if (isAstSelfContainer(member, aliasName)) hasSelfContainer = true;
  }
  return (
    tags.has("TSStringKeyword") &&
    tags.has("TSNumberKeyword") &&
    tags.has("TSBooleanKeyword") &&
    hasSelfContainer
  );
}

/** Inspects a resolved Zod schema type for an inner disguised JSON output type. 해석된 Zod 스키마 타입의 내부 출력 타입이 위장 JSON 값인지 검사한다. */
function zodCallOutputsDisguisedJson(
  callNode: object,
  services: TsParserServices,
): boolean {
  const tsNode = services.esTreeNodeToTSNodeMap?.get(callNode);
  const checker = services.program?.getTypeChecker();
  if (!tsNode || !checker) return false;
  const callType = checker.getTypeAtLocation(tsNode);
  const zodMeta = callType.getProperty("_zod");
  if (!zodMeta) return false;
  const metaType = checker.getTypeOfSymbolAtLocation(zodMeta, tsNode);
  const outputSym = metaType.getProperty("output");
  if (!outputSym) return false;
  const outputType = checker.getTypeOfSymbolAtLocation(outputSym, tsNode);
  return isDisguisedJsonValueType(outputType, checker);
}

/** Checks a `TSTypeAliasDeclaration` using the TypeChecker when available, or AST fallback otherwise. 가능한 경우 TypeChecker로, 그렇지 않으면 AST 폴백으로 `TSTypeAliasDeclaration`을 검사한다. */
function isDisguisedTypeAlias(
  node: object,
  services: TsParserServices | null,
  checker: ts.TypeChecker | null,
): boolean {
  if (checker && services?.esTreeNodeToTSNodeMap) {
    const tsNode = services.esTreeNodeToTSNodeMap.get(node);
    if (!tsNode) return false;
    return isDisguisedJsonValueType(checker.getTypeAtLocation(tsNode), checker);
  }
  return isDisguisedJsonAliasAst(node);
}

/**
 * ESLint rule banning disguised recursive `JsonValue` type aliases and `z.lazy` JSON catch-all schemas.
 * 위장된 재귀 `JsonValue` 타입 별칭과 `z.lazy` 만능 JSON 스키마를 금지하는 ESLint 규칙.
 */
export const noDisguisedJsonValueRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow disguised recursive JsonValue type aliases and z.lazy JSON catch-all unions.",
    },
    schema: [],
    messages: {
      disguisedJsonValue: DISGUISED_JSON_MESSAGE,
    },
  },
  create(context) {
    const services = readParserServices(context);
    const checker = services?.program?.getTypeChecker() ?? null;

    return {
      TSTypeAliasDeclaration(node: Rule.Node) {
        if (isDisguisedTypeAlias(node, services, checker)) {
          context.report({ node, messageId: "disguisedJsonValue" });
        }
      },
      CallExpression(node) {
        if (!isZodMethodCall(node, "lazy")) return;
        const returned = extractLazyCallbackReturn(node);
        if (
          isDisguisedZodUnion(returned) ||
          (services && zodCallOutputsDisguisedJson(node, services))
        ) {
          context.report({ node, messageId: "disguisedJsonValue" });
        }
      },
    };
  },
};
