import {
  AliasNode,
  ColumnNode,
  DeleteQueryNode,
  IdentifierNode,
  InsertQueryNode,
  OperationNodeTransformer,
  ReferenceNode,
  SelectAllNode,
  SelectQueryNode,
  TableNode,
  UpdateQueryNode,
  type KyselyPlugin,
  type OperationNode,
  type PluginTransformQueryArgs,
  type PluginTransformResultArgs,
  type QueryId,
  type QueryResult,
  type RootOperationNode,
  type SchemableIdentifierNode,
  type SelectionNode,
  type SelectModifierNode,
  type UnknownRow,
  type UpdateQueryNode as UpdateQueryNodeType,
} from "kysely";
import { base64ToBytes } from "./binaryEncoding.ts";
import {
  COLUMN_KINDS_BY_TABLE,
  UNAMBIGUOUS_COLUMN_KINDS,
  fromSqliteTableName,
  toSqliteTableName,
  type RelationalColumnKind,
} from "./schemaMetadata.ts";

/**
 * Checks whether a `SelectModifierNode` is an unsupported PostgreSQL row-lock modifier.
 * `SelectModifierNode`가 SQLite에서 지원되지 않는 PostgreSQL 행 잠금 수식어인지 확인한다.
 *
 * @param node - Select modifier AST node. Select 수식어 AST 노드.
 * @returns True when it should be stripped. 제거해야 하면 true.
 */
function isUnsupportedRowLock(node: SelectModifierNode): boolean {
  return (
    node.modifier === "ForUpdate" ||
    node.modifier === "ForShare" ||
    node.modifier === "ForNoKeyUpdate" ||
    node.modifier === "ForKeyShare"
  );
}

/**
 * Kysely AST transformer that flattens `schema.table` names into `schema__table`
 * and strips PostgreSQL-only row-lock modifiers before SQLite compilation.
 * SQLite 컴파일 전에 `schema.table` 이름을 `schema__table`로 평탄화하고
 * PostgreSQL 전용 행 잠금 수식어를 제거하는 Kysely AST 변환기.
 */
class SqliteTableRewriteTransformer extends OperationNodeTransformer {
  protected override transformSchemableIdentifier(
    node: SchemableIdentifierNode,
    queryId?: QueryId,
  ): SchemableIdentifierNode {
    const transformed = super.transformSchemableIdentifier(node, queryId);
    if (!transformed.schema) return transformed;
    const flattened = toSqliteTableName(
      `${transformed.schema.name}.${transformed.identifier.name}`,
    );
    return {
      ...transformed,
      schema: undefined,
      identifier: IdentifierNode.create(flattened),
    };
  }

  protected override transformSelectQuery(
    node: SelectQueryNode,
    queryId?: QueryId,
  ): SelectQueryNode {
    const transformed = super.transformSelectQuery(node, queryId);
    if (!transformed.endModifiers || transformed.endModifiers.length === 0) {
      return transformed;
    }
    const filtered = transformed.endModifiers.filter(
      (modifier) => !isUnsupportedRowLock(modifier),
    );
    if (filtered.length === transformed.endModifiers.length) {
      return transformed;
    }
    return {
      ...transformed,
      endModifiers: filtered.length > 0 ? filtered : undefined,
    };
  }
}

/**
 * Resolves a qualified `schema.table` name from a Kysely `TableNode`.
 * Kysely `TableNode`에서 정규화된 `schema.table` 이름을 추출한다.
 *
 * @param node - Kysely table AST node. Kysely 테이블 AST 노드.
 * @returns Qualified table name. 정규화된 테이블 이름.
 */
function qualifiedTableFromNode(node: TableNode): string {
  if (node.table.schema) {
    return `${node.table.schema.name}.${node.table.identifier.name}`;
  }
  return fromSqliteTableName(node.table.identifier.name);
}

interface QueryScope {
  readonly aliasMap: Map<string, string>;
  readonly tables: string[];
}

/**
 * Registers one `FROM` or `JOIN` source node into the table-alias lookup map.
 * `FROM` 또는 `JOIN` 소스 노드 하나를 테이블 별칭 조회 맵에 등록한다.
 *
 * @param source - Source AST node. 소스 AST 노드.
 * @param scope - Active query table scope. 현재 쿼리 테이블 스코프.
 */
function registerSourceNode(source: OperationNode, scope: QueryScope): void {
  if (TableNode.is(source)) {
    const qualified = qualifiedTableFromNode(source);
    scope.tables.push(qualified);
    scope.aliasMap.set(source.table.identifier.name, qualified);
    scope.aliasMap.set(qualified, qualified);
    return;
  }
  if (
    AliasNode.is(source) &&
    TableNode.is(source.node) &&
    IdentifierNode.is(source.alias)
  ) {
    const qualified = qualifiedTableFromNode(source.node);
    scope.tables.push(qualified);
    scope.aliasMap.set(source.alias.name, qualified);
  }
}

/**
 * Merges all coerced column kinds belonging to a qualified table into `target`.
 * 정규화된 테이블의 모든 변환 대상 컬럼 종류를 `target` 맵에 병합한다.
 *
 * @param tableName - Qualified table name. 정규화된 테이블 이름.
 * @param target - Output column-kind map. 출력 컬럼 종류 맵.
 */
function mergeTableColumnKinds(
  tableName: string,
  target: Map<string, RelationalColumnKind>,
): void {
  if (!Object.prototype.hasOwnProperty.call(COLUMN_KINDS_BY_TABLE, tableName)) {
    return;
  }
  const kinds = COLUMN_KINDS_BY_TABLE[tableName];
  for (const [column, kind] of Object.entries(kinds)) {
    target.set(column, kind);
  }
}

/**
 * Looks up the coercion kind of a column across candidate qualified tables.
 * 후보 정규화 테이블 목록에서 지정된 컬럼의 변환 종류를 조회한다.
 *
 * @param columnName - Column name to inspect. 조회할 컬럼 이름.
 * @param candidateTables - Candidate qualified table names. 후보 정규화 테이블 이름 목록.
 * @returns Matching column kind, or `undefined`. 일치하는 컬럼 종류 또는 `undefined`.
 */
function findColumnKind(
  columnName: string,
  candidateTables: readonly string[],
): RelationalColumnKind | undefined {
  for (const tableName of candidateTables) {
    if (!Object.prototype.hasOwnProperty.call(COLUMN_KINDS_BY_TABLE, tableName)) {
      continue;
    }
    const tableKinds = COLUMN_KINDS_BY_TABLE[tableName];
    if (Object.prototype.hasOwnProperty.call(tableKinds, columnName)) {
      return tableKinds[columnName];
    }
  }
  return undefined;
}

/**
 * Resolves the candidate table list for a `ReferenceNode` using the query alias map.
 * 쿼리 별칭 맵을 사용하여 `ReferenceNode`의 후보 테이블 목록을 결정한다.
 *
 * @param ref - Column reference AST node. 컬럼 참조 AST 노드.
 * @param scope - Active query table scope. 현재 쿼리 테이블 스코프.
 * @returns Candidate qualified table names. 후보 정규화 테이블 이름 목록.
 */
function resolveReferenceTables(
  ref: ReferenceNode,
  scope: QueryScope,
): readonly string[] {
  if (!ref.table) return scope.tables;
  const rawName = ref.table.table.schema
    ? `${ref.table.table.schema.name}.${ref.table.table.identifier.name}`
    : ref.table.table.identifier.name;
  return [scope.aliasMap.get(rawName) ?? fromSqliteTableName(rawName)];
}

/**
 * Records the coercion kind(s) produced by a single `SelectionNode`.
 * 단일 `SelectionNode`가 생성하는 컬럼 변환 종류를 기록한다.
 *
 * @param selection - Selection AST node. 선택 절 AST 노드.
 * @param scope - Active query table scope. 현재 쿼리 테이블 스코프.
 * @param result - Output column-kind map. 출력 컬럼 종류 맵.
 */
function recordSelectionKinds(
  selection: SelectionNode,
  scope: QueryScope,
  result: Map<string, RelationalColumnKind>,
): void {
  const inner = selection.selection;
  if (SelectAllNode.is(inner)) {
    for (const table of scope.tables) mergeTableColumnKinds(table, result);
    return;
  }
  if (ReferenceNode.is(inner)) {
    recordReferenceKinds(inner, scope, result);
    return;
  }
  if (AliasNode.is(inner) && IdentifierNode.is(inner.alias)) {
    recordAliasedKind(inner.node, inner.alias.name, scope, result);
  }
}

/**
 * Records coercion kind(s) for an unaliased `ReferenceNode` selection.
 * 별칭 없는 `ReferenceNode` 선택 절의 변환 종류를 기록한다.
 *
 * @param ref - Reference AST node. 참조 AST 노드.
 * @param scope - Active query table scope. 현재 쿼리 테이블 스코프.
 * @param result - Output column-kind map. 출력 컬럼 종류 맵.
 */
function recordReferenceKinds(
  ref: ReferenceNode,
  scope: QueryScope,
  result: Map<string, RelationalColumnKind>,
): void {
  const targets = resolveReferenceTables(ref, scope);
  if (SelectAllNode.is(ref.column)) {
    for (const table of targets) mergeTableColumnKinds(table, result);
    return;
  }
  const kind = findColumnKind(ref.column.column.name, targets);
  if (kind) result.set(ref.column.column.name, kind);
}

/**
 * Records coercion kind for an aliased column or reference selection.
 * 별칭이 붙은 컬럼 또는 참조 선택 절의 변환 종류를 기록한다.
 *
 * @param inner - Aliased expression node. 별칭이 부여된 식 노드.
 * @param aliasName - Output result column alias. 출력 결과 컬럼 별칭.
 * @param scope - Active query table scope. 현재 쿼리 테이블 스코프.
 * @param result - Output column-kind map. 출력 컬럼 종류 맵.
 */
function recordAliasedKind(
  inner: OperationNode,
  aliasName: string,
  scope: QueryScope,
  result: Map<string, RelationalColumnKind>,
): void {
  let columnName: string | undefined;
  let targets: readonly string[] = scope.tables;
  if (ReferenceNode.is(inner) && ColumnNode.is(inner.column)) {
    columnName = inner.column.column.name;
    targets = resolveReferenceTables(inner, scope);
  } else if (ColumnNode.is(inner)) {
    columnName = inner.column.name;
  }
  if (!columnName) return;
  const kind = findColumnKind(columnName, targets);
  if (kind) result.set(aliasName, kind);
}

/**
 * Inspects a `SelectQueryNode` to map output column names to runtime coercion kinds.
 * `SelectQueryNode`를 분석하여 출력 컬럼 이름별 런타임 변환 종류 맵을 만든다.
 *
 * @param node - Root select query node. 루트 SELECT 쿼리 노드.
 * @returns Column-kind map for the query result. 쿼리 결과의 컬럼 변환 종류 맵.
 */
function collectSelectColumnKinds(
  node: SelectQueryNode,
): Map<string, RelationalColumnKind> {
  const scope: QueryScope = { aliasMap: new Map(), tables: [] };
  for (const fromItem of node.from?.froms ?? []) {
    registerSourceNode(fromItem, scope);
  }
  for (const join of node.joins ?? []) registerSourceNode(join.table, scope);
  const result = new Map<string, RelationalColumnKind>();
  for (const selection of node.selections ?? []) {
    recordSelectionKinds(selection, scope, result);
  }
  return result;
}

/**
 * Inspects `INSERT/UPDATE/DELETE ... RETURNING` queries for returned column kinds.
 * `INSERT/UPDATE/DELETE ... RETURNING` 쿼리에서 반환 컬럼 변환 종류를 수집한다.
 *
 * @param node - Root mutation query node. 루트 변경 쿼리 노드.
 * @returns Column-kind map if a `RETURNING` clause is present, else `undefined`. `RETURNING` 절이 있으면 컬럼 종류 맵, 없으면 `undefined`.
 */
function collectReturningColumnKinds(
  node: InsertQueryNode | UpdateQueryNodeType | DeleteQueryNode,
): Map<string, RelationalColumnKind> | undefined {
  if (!node.returning) return undefined;
  const scope: QueryScope = { aliasMap: new Map(), tables: [] };
  if (InsertQueryNode.is(node) && node.into) {
    registerSourceNode(node.into, scope);
  } else if (UpdateQueryNode.is(node) && node.table) {
    registerSourceNode(node.table, scope);
  } else if (DeleteQueryNode.is(node)) {
    for (const fromItem of node.from.froms) registerSourceNode(fromItem, scope);
  }
  const result = new Map<string, RelationalColumnKind>();
  for (const selection of node.returning.selections) {
    recordSelectionKinds(selection, scope, result);
  }
  return result;
}

/**
 * Parses a JSON string safely, preserving the original string if malformed.
 * JSON 문자열을 안전하게 파싱하며, 유효하지 않으면 원본 문자열을 유지한다.
 *
 * @param raw - Raw JSON text from SQLite. SQLite에서 읽은 원시 JSON 문자열.
 * @returns Parsed value or the original string on failure. 파싱된 값 또는 실패 시 원본 문자열.
 */
function safeParseJsonCell(raw: string): unknown {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    return raw;
  }
}

/**
 * Coerces a single SQLite result cell according to its relational column kind.
 * 관계형 컬럼 종류에 따라 단일 SQLite 결과 셀 값을 변환한다.
 *
 * @param value - Raw cell value from SQLite. SQLite에서 읽은 원시 셀 값.
 * @param kind - Target relational column kind. 대상 관계형 컬럼 종류.
 * @returns Coerced value. 변환된 값.
 */
function coerceCellValue(value: unknown, kind: RelationalColumnKind): unknown {
  if (value === null || value === undefined) return value;
  if (kind === "boolean") {
    if (value === 0) return false;
    if (value === 1) return true;
    return value;
  }
  if (kind === "json" && typeof value === "string") {
    return safeParseJsonCell(value);
  }
  if (kind === "binary" && typeof value === "string") {
    return base64ToBytes(value);
  }
  return value;
}

/**
 * Resolves the coercion kind for one output column name.
 * 출력 컬럼 이름 하나의 변환 종류를 결정한다.
 *
 * @param columnName - Output column name. 출력 컬럼 이름.
 * @param explicitKinds - Query-scoped column-kind map, if inspected. 분석된 쿼리별 컬럼 종류 맵.
 * @returns Coercion kind or `undefined`. 변환 종류 또는 `undefined`.
 */
function resolveCellKind(
  columnName: string,
  explicitKinds: ReadonlyMap<string, RelationalColumnKind> | undefined,
): RelationalColumnKind | undefined {
  if (explicitKinds) return explicitKinds.get(columnName);
  if (Object.prototype.hasOwnProperty.call(UNAMBIGUOUS_COLUMN_KINDS, columnName)) {
    return UNAMBIGUOUS_COLUMN_KINDS[columnName];
  }
  return undefined;
}

/**
 * Coerces a single result row copy-on-write, returning the original object when unchanged.
 * 단일 결과 행을 Copy-On-Write 방식으로 변환하며, 변경이 없으면 원본 객체를 반환한다.
 *
 * @param row - Input result row. 입력 결과 행.
 * @param explicitKinds - Query-scoped column-kind map, if inspected. 분석된 쿼리별 컬럼 종류 맵.
 * @returns Original or coerced row object. 원본 또는 변환된 행 객체.
 */
function coerceResultRow(
  row: UnknownRow,
  explicitKinds: ReadonlyMap<string, RelationalColumnKind> | undefined,
): UnknownRow {
  const entries = Object.entries(row);
  let next: UnknownRow | null = null;
  for (let index = 0; index < entries.length; index++) {
    const [columnName, rawValue] = entries[index];
    const kind = resolveCellKind(columnName, explicitKinds);
    const coerced = kind ? coerceCellValue(rawValue, kind) : rawValue;
    if (coerced !== rawValue && next === null) {
      next = {};
      for (let prev = 0; prev < index; prev++) {
        next[entries[prev][0]] = entries[prev][1];
      }
    }
    if (next !== null) next[columnName] = coerced;
  }
  return next ?? row;
}

/**
 * Kysely plugin that adapts PostgreSQL-qualified schemas and column types to SQLite.
 * PostgreSQL 정규화 스키마와 컬럼 타입을 SQLite에 맞게 변환하는 Kysely 플러그인.
 */
export class SqliteRelationalPlugin implements KyselyPlugin {
  private readonly transformer = new SqliteTableRewriteTransformer();
  private readonly queryColumnKinds = new WeakMap<
    QueryId,
    Map<string, RelationalColumnKind>
  >();

  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    if (SelectQueryNode.is(args.node)) {
      this.queryColumnKinds.set(
        args.queryId,
        collectSelectColumnKinds(args.node),
      );
    } else if (
      InsertQueryNode.is(args.node) ||
      UpdateQueryNode.is(args.node) ||
      DeleteQueryNode.is(args.node)
    ) {
      const returningKinds = collectReturningColumnKinds(args.node);
      if (returningKinds) {
        this.queryColumnKinds.set(args.queryId, returningKinds);
      }
    }
    return this.transformer.transformNode(args.node, args.queryId);
  }

  transformResult(
    args: PluginTransformResultArgs,
  ): Promise<QueryResult<UnknownRow>> {
    const explicitKinds = this.queryColumnKinds.get(args.queryId);
    if (explicitKinds && explicitKinds.size === 0) {
      return Promise.resolve(args.result);
    }
    const rows = args.result.rows;
    if (rows.length === 0) {
      return Promise.resolve(args.result);
    }
    let nextRows: UnknownRow[] | null = null;
    for (let index = 0; index < rows.length; index++) {
      const original = rows[index];
      const coerced = coerceResultRow(original, explicitKinds);
      if (coerced !== original && nextRows === null) {
        nextRows = rows.slice(0, index);
      }
      if (nextRows !== null) nextRows.push(coerced);
    }
    return Promise.resolve(
      nextRows ? { ...args.result, rows: nextRows } : args.result,
    );
  }
}
