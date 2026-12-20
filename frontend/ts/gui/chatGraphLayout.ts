import type {
  ChatBranchEdge,
  ChatBranchGraph,
  DisplayNode,
  RenderedChatNode,
} from "./chatGraphTypes";

/**
 * Hierarchical layout info for one display node (Reingold-Tilford variant).
 * 하나의 디스플레이 노드에 대한 계층 레이아웃 정보(Reingold-Tilford 변형)입니다.
 */
interface NodeLayoutInfo {
  childOffsets: Map<string, number>;
  leftContour: number[];
  rightContour: number[];
  chain?: { tailId: string; length: number };
}

/** Inputs consumed by the layout stage from the display graph builder. 디스플레이 그래프 빌더로부터 레이아웃 단계가 소비하는 입력값입니다. */
export interface GraphLayoutInput {
  displayNodes: Map<string, DisplayNode>;
  displayRootIds: string[];
  edges: ChatBranchEdge[];
  timelineCount: number;
  messageCount: number;
}

/** Absolute position of a laid-out node. 배치된 노드의 절대 위치입니다. */
interface NodePosition {
  x: number;
  y: number;
}

/** Contour values shifted by a root offset. 루트 오프셋이 적용된 컨투어 값입니다. */
interface ContourValue {
  left: number;
  right: number;
}

/**
 * Computes depth contours for the display node tree, storing single-child
 * chains as compact `{tailId, length}` records to keep memory O(N).
 * 디스플레이 노드 트리의 깊이 컨투어를 계산하며, 단일 자식 체인을
 * 컴팩트한 `{tailId, length}` 레트로 저장해 메모리를 O(N)으로 유지합니다.
 */
class ContourLayout {
  private readonly layoutInfo = new Map<string, NodeLayoutInfo>();
  private readonly visitingSubtree = new Set<string>();

  constructor(private readonly displayNodes: Map<string, DisplayNode>) {}

  /** Layout info for a node, if computed. 계산된 경우 노드의 레이아웃 정보입니다. */
  getLayout(nodeId: string): NodeLayoutInfo | undefined {
    return this.layoutInfo.get(nodeId);
  }

  /**
   * Reads the left contour value at a depth, resolving through chains.
   * 깊이의 왼쪽 컨투어 값을 읽으며 체인을 통해 해석합니다.
   *
   * @param id - Node id. 노드 id입니다.
   * @param depth - Depth index. 깊이 인덱스입니다.
   * @returns Contour value, if available. 사용 가능한 경우 컨투어 값입니다.
   */
  leftAt(id: string, depth: number): number | undefined {
    const layout = this.layoutInfo.get(id);
    if (!layout) return undefined;
    const chain = layout.chain;
    if (!chain) return layout.leftContour[depth];
    if (depth < chain.length) return 0;
    return this.layoutInfo.get(chain.tailId)?.leftContour[
      depth - chain.length
    ];
  }

  /**
   * Reads the right contour value at a depth, resolving through chains.
   * 깊이의 오른쪽 컨투어 값을 읽으며 체인을 통해 해석합니다.
   *
   * @param id - Node id. 노드 id입니다.
   * @param depth - Depth index. 깊이 인덱스입니다.
   * @returns Contour value, if available. 사용 가능한 경우 컨투어 값입니다.
   */
  rightAt(id: string, depth: number): number | undefined {
    const layout = this.layoutInfo.get(id);
    if (!layout) return undefined;
    const chain = layout.chain;
    if (!chain) return layout.rightContour[depth];
    if (depth < chain.length) return 0;
    return this.layoutInfo.get(chain.tailId)?.rightContour[
      depth - chain.length
    ];
  }

  /**
   * Total contour depth of a node, chains included.
   * 체인을 포함한 노드의 전체 컨투어 깊이입니다.
   *
   * @param id - Node id. 노드 id입니다.
   * @returns Contour length. 컨투어 길이입니다.
   */
  contourLength(id: string): number {
    const layout = this.layoutInfo.get(id);
    if (!layout) return 0;
    const chain = layout.chain;
    if (!chain) return layout.leftContour.length;
    const tail = this.layoutInfo.get(chain.tailId);
    return chain.length + (tail ? tail.leftContour.length : 0);
  }

  /**
   * Computes layout info for a subtree, memoized and cycle-guarded.
   * 서브트리에 대한 레이아웃 정보를 계산하며 메모이제이션과 순환 가드를 합니다.
   *
   * @param nodeId - Root node id. 루트 노드 id입니다.
   * @returns Computed layout info. 계산된 레이아웃 정보입니다.
   */
  layoutSubtree(nodeId: string): NodeLayoutInfo {
    const cached = this.layoutInfo.get(nodeId);
    if (cached) return cached;
    if (this.visitingSubtree.has(nodeId)) {
      return { childOffsets: new Map(), leftContour: [0], rightContour: [0] };
    }

    this.visitingSubtree.add(nodeId);

    const children = this.displayNodes.get(nodeId)?.children ?? [];
    if (children.length === 0) return this.layoutLeaf(nodeId);
    if (children.length === 1) {
      return this.layoutSingleChild(nodeId, children[0]);
    }

    children.forEach((childId) => this.layoutSubtree(childId));
    return this.layoutBranchNode(nodeId, children);
  }

  /**
   * Runs an iterative post-order layout over the subtree rooted at `nodeId`.
   * `nodeId`를 루트로 하는 서브트리에 대해 반복 후위 순서 레이아웃을 실행합니다.
   *
   * @param nodeId - Root node id. 루트 노드 id입니다.
   * @returns Layout info of the root. 루트의 레이아웃 정보입니다.
   */
  computeLayout(nodeId: string): NodeLayoutInfo {
    const order = this.collectPostOrder(nodeId);
    for (let index = order.length - 1; index >= 0; index--) {
      this.layoutSubtree(order[index]);
    }

    const layout = this.layoutInfo.get(nodeId);
    if (layout) return layout;
    return { childOffsets: new Map(), leftContour: [0], rightContour: [0] };
  }

  private collectPostOrder(nodeId: string): string[] {
    // Iterative post-order: process children before the parent without recursion.
    const stack: string[] = [nodeId];
    const order: string[] = [];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) continue;
      if (seen.has(current)) continue;
      seen.add(current);
      if (this.layoutInfo.has(current)) continue;
      order.push(current);
      for (const childId of this.displayNodes.get(current)?.children ?? []) {
        if (!this.layoutInfo.has(childId)) stack.push(childId);
      }
    }
    return order;
  }

  private layoutLeaf(nodeId: string): NodeLayoutInfo {
    this.visitingSubtree.delete(nodeId);
    const leafInfo: NodeLayoutInfo = {
      childOffsets: new Map(),
      leftContour: [0],
      rightContour: [0],
    };
    this.layoutInfo.set(nodeId, leafInfo);
    return leafInfo;
  }

  private layoutSingleChild(nodeId: string, childId: string): NodeLayoutInfo {
    const childLayout = this.layoutSubtree(childId);
    this.visitingSubtree.delete(nodeId);
    const singleInfo: NodeLayoutInfo = {
      childOffsets: new Map([[childId, 0]]),
      leftContour: [],
      rightContour: [],
      chain: {
        tailId: childLayout.chain?.tailId ?? childId,
        length: (childLayout.chain?.length ?? 0) + 1,
      },
    };
    this.layoutInfo.set(nodeId, singleInfo);
    return singleInfo;
  }

  private layoutBranchNode(
    nodeId: string,
    children: string[],
  ): NodeLayoutInfo {
    const { childX, accumLeft, accumRight } = this.accumulateBranch(children);
    const centerOffset = (childX[0] + childX[childX.length - 1]) / 2;

    const childOffsets = new Map<string, number>();
    for (let i = 0; i < children.length; i++) {
      childOffsets.set(children[i], childX[i] - centerOffset);
    }

    this.visitingSubtree.delete(nodeId);
    const branchInfo: NodeLayoutInfo = {
      childOffsets,
      leftContour: [0, ...accumLeft.map((x) => x - centerOffset)],
      rightContour: [0, ...accumRight.map((x) => x - centerOffset)],
    };
    this.layoutInfo.set(nodeId, branchInfo);
    return branchInfo;
  }

  private accumulateBranch(children: string[]): {
    childX: number[];
    accumLeft: number[];
    accumRight: number[];
  } {
    const childX: number[] = [0];
    const firstDepth = this.contourLength(children[0]);
    const accumLeft: number[] = [];
    const accumRight: number[] = [];
    for (let d = 0; d < firstDepth; d++) {
      accumLeft.push(this.leftAt(children[0], d) ?? 0);
      accumRight.push(this.rightAt(children[0], d) ?? 0);
    }

    for (let i = 1; i < children.length; i++) {
      const curId = children[i];
      const curDepth = this.contourLength(curId);
      const shift = this.computeShift(accumRight, curId, curDepth);
      childX.push(shift);
      this.mergeContour(accumLeft, accumRight, {
        curId,
        shift,
        depth: curDepth,
      });
    }
    return { childX, accumLeft, accumRight };
  }

  private computeShift(
    accumRight: number[],
    curId: string,
    curDepth: number,
  ): number {
    let shift = 1;
    const overlap = Math.min(accumRight.length, curDepth);
    for (let d = 0; d < overlap; d++) {
      const gap = accumRight[d] - (this.leftAt(curId, d) ?? 0) + 1;
      if (gap > shift) shift = gap;
    }
    return shift;
  }

  private mergeContour(
    accumLeft: number[],
    accumRight: number[],
    contour: { curId: string; shift: number; depth: number },
  ): void {
    const { curId, shift } = contour;
    for (let d = 0; d < contour.depth; d++) {
      const l = (this.leftAt(curId, d) ?? 0) + shift;
      const r = (this.rightAt(curId, d) ?? 0) + shift;
      if (d < accumLeft.length) {
        if (l < accumLeft[d]) accumLeft[d] = l;
        if (r > accumRight[d]) accumRight[d] = r;
      } else {
        accumLeft.push(l);
        accumRight.push(r);
      }
    }
  }
}

/**
 * Collects shifted contour values of one root.
 * 한 루트의 이동된 컨투어 값을 수집합니다.
 *
 * @param layout - Contour layout. 컨투어 레이아웃입니다.
 * @param rootId - Root node id. 루트 노드 id입니다.
 * @param shift - Horizontal shift. 수평 이동량입니다.
 * @returns Contour values per depth. 깊이별 컨투어 값입니다.
 */
function collectContourValues(
  layout: ContourLayout,
  rootId: string,
  shift: number,
): ContourValue[] {
  const values: ContourValue[] = [];
  const depth = layout.contourLength(rootId);
  for (let d = 0; d < depth; d++) {
    values.push({
      left: (layout.leftAt(rootId, d) ?? 0) + shift,
      right: (layout.rightAt(rootId, d) ?? 0) + shift,
    });
  }
  return values;
}

/**
 * Computes the horizontal shift keeping a root clear of the global contour.
 * 루트가 전역 컨투어와 겹치지 않도록 유지하는 수평 이동량을 계산합니다.
 *
 * @param layout - Contour layout. 컨투어 레이아웃입니다.
 * @param globalRight - Global right contour. 전역 오른쪽 컨투어입니다.
 * @param rootId - Root node id. 루트 노드 id입니다.
 * @returns Computed shift. 계산된 이동량입니다.
 */
function computeRootShift(
  layout: ContourLayout,
  globalRight: number[],
  rootId: string,
): number {
  let shift = 1;
  const overlap = Math.min(globalRight.length, layout.contourLength(rootId));
  for (let d = 0; d < overlap; d++) {
    const gap = (globalRight[d] ?? 0) - (layout.leftAt(rootId, d) ?? 0) + 1;
    if (gap > shift) shift = gap;
  }
  return shift;
}

/**
 * Merges per-depth contour values into the global contour arrays.
 * 깊이별 컨투어 값을 전역 컨투어 배열에 병합합니다.
 *
 * @param globalLeft - Global left contour. 전역 왼쪽 컨투어입니다.
 * @param globalRight - Global right contour. 전역 오른쪽 컨투어입니다.
 * @param values - Values to merge. 병합할 값들입니다.
 */
function extendGlobalContour(
  globalLeft: number[],
  globalRight: number[],
  values: ContourValue[],
): void {
  for (let d = 0; d < values.length; d++) {
    const { left: l, right: r } = values[d];
    if (d < globalLeft.length) {
      if (l < globalLeft[d]) globalLeft[d] = l;
      if (r > globalRight[d]) globalRight[d] = r;
    } else {
      globalLeft.push(l);
      globalRight.push(r);
    }
  }
}

/**
 * Packs multiple roots side-by-side using depth contours.
 * 깊이 컨투어를 사용해 여러 루트를 나란히 패킹합니다.
 *
 * @param layout - Contour layout. 컨투어 레이아웃입니다.
 * @param displayRootIds - Root node ids. 루트 노드 id들입니다.
 * @returns Root id to x position map. 루트 id에서 x 위치 매핑입니다.
 */
function packRootPositions(
  layout: ContourLayout,
  displayRootIds: string[],
): Map<string, number> {
  const rootPositions = new Map<string, number>();
  const globalLeftContour: number[] = [];
  const globalRightContour: number[] = [];

  for (const rootId of displayRootIds) {
    if (!layout.getLayout(rootId)) continue;
    const shift =
      rootPositions.size === 0
        ? 0
        : computeRootShift(layout, globalRightContour, rootId);
    rootPositions.set(rootId, shift);
    extendGlobalContour(
      globalLeftContour,
      globalRightContour,
      collectContourValues(layout, rootId, shift),
    );
  }
  return rootPositions;
}

/**
 * Assigns absolute coordinates via iterative DFS from each root.
 * 각 루트부터 반복 DFS로 절대 좌표를 할당합니다.
 *
 * @param layout - Contour layout. 컨투어 레이아웃입니다.
 * @param displayNodes - Display node map. 디스플레이 노드 맵입니다.
 * @param displayRootIds - Root node ids. 루트 노드 id들입니다.
 * @param rootPositions - Packed root x positions. 패킹된 루트 x 위치들입니다.
 * @returns Node id to position map. 노드 id에서 위치 매핑입니다.
 */
function assignPositions(
  layout: ContourLayout,
  displayNodes: Map<string, DisplayNode>,
  displayRootIds: string[],
  rootPositions: Map<string, number>,
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  const stack: { nodeId: string; absX: number; depth: number }[] = [];

  const visit = (startNodeId: string, absX: number, depth: number) => {
    stack.push({ nodeId: startNodeId, absX, depth });
    while (stack.length > 0) {
      const entry = stack.pop();
      if (entry === undefined) continue;
      const { nodeId, absX: x, depth: y } = entry;
      if (positions.has(nodeId)) continue;
      positions.set(nodeId, { x, y });
      const nodeLayout = layout.getLayout(nodeId);
      if (!nodeLayout) continue;
      const children = displayNodes.get(nodeId)?.children ?? [];
      for (const childId of children) {
        const relX = nodeLayout.childOffsets.get(childId) ?? 0;
        stack.push({ nodeId: childId, absX: x + relX, depth: y + 1 });
      }
    }
  };

  for (const rootId of displayRootIds) {
    visit(rootId, rootPositions.get(rootId) ?? 0, 0);
  }
  for (const nodeId of displayNodes.keys()) {
    if (!positions.has(nodeId)) visit(nodeId, 0, 0);
  }
  return positions;
}

/**
 * Normalizes positions so the leftmost node sits at x = 0.
 * 가장 왼쪽 노드가 x = 0에 오도록 위치를 정규화합니다.
 *
 * @param positions - Position map. 위치 맵입니다.
 */
function normalizePositions(positions: Map<string, NodePosition>): void {
  let minX = Number.POSITIVE_INFINITY;
  for (const pos of positions.values()) if (pos.x < minX) minX = pos.x;

  if (Number.isFinite(minX) && minX !== 0) {
    for (const pos of positions.values()) pos.x -= minX;
  }
}

/**
 * Lays out the display graph and assembles the final chat branch graph.
 * 디스플레이 그래프를 배치하고 최종 채팅 분기 그래프를 조립합니다.
 *
 * @param input - Display graph input. 디스플레이 그래프 입력값입니다.
 * @returns Rendered chat branch graph. 렌더링된 채팅 분기 그래프입니다.
 */
export function buildChatMessageGraphLayout(
  input: GraphLayoutInput,
): ChatBranchGraph {
  const layout = new ContourLayout(input.displayNodes);
  for (const rootId of input.displayRootIds) layout.computeLayout(rootId);
  for (const nodeId of input.displayNodes.keys()) layout.computeLayout(nodeId);

  const rootPositions = packRootPositions(layout, input.displayRootIds);
  const positions = assignPositions(
    layout,
    input.displayNodes,
    input.displayRootIds,
    rootPositions,
  );
  normalizePositions(positions);

  const nodes: RenderedChatNode[] = [];
  for (const { node } of input.displayNodes.values()) {
    nodes.push({ ...node, ...(positions.get(node.id) ?? { x: 0, y: 0 }) });
  }

  nodes.sort((a, b) => a.y - b.y || a.x - b.x);

  const columns = Math.max(
    1,
    Math.ceil(Math.max(...nodes.map((node) => node.x), 0)) + 1,
  );
  const rows = Math.max(1, Math.max(...nodes.map((node) => node.y), 0) + 1);
  const collapsedMessageCount = nodes.reduce(
    (total, node) => total + node.collapsedCount,
    0,
  );

  return {
    nodes,
    edges: input.edges,
    columns,
    rows,
    timelineCount: input.timelineCount,
    messageCount: input.messageCount,
    collapsedMessageCount,
  };
}