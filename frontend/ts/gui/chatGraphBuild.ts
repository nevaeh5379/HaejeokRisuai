import type { Message } from "@risuai/protocol/domain/database.ts";
import type {
  ChatBranchEdge,
  ChatBranchGraph,
  ChatGraphBuildOptions,
  ChatGraphDensity,
  ChatGraphTimeline,
  DisplayNode,
  MutableMessageNode,
  RenderedChatNode,
} from "./chatGraphTypes";
import {
  buildChatMessageGraphLayout,
  type GraphLayoutInput,
} from "./chatGraphLayout";

const LONG_CHAT_THRESHOLD = 80;
const CONTEXT_RADIUS = 2;
const MIN_COLLAPSED_RUN = 6;

/**
 * Truncates a message preview to at most 180 characters.
 * 메시지 미리보기를 최대 180자로 자릅니다.
 *
 * @param message - Message to preview. 미리보기할 메시지입니다.
 * @returns Single-line truncated preview. 한 줄로 자른 미리보기입니다.
 */
function messagePreview(message: Message): string {
  const plain = message.data.replace(/\s+/g, " ").trim();
  return plain.length > 180 ? `${plain.slice(0, 177)}...` : plain;
}

/**
 * Reads the generation model name of a message.
 * 메시지의 생성 모델 이름을 읽습니다.
 *
 * @param message - Message to read from. 이름을 읽을 메시지입니다.
 * @returns Model name, empty when unknown. 알 수 없으면 빈 문자열인 모델 이름입니다.
 */
function messageModel(message: Message): string {
  return message.generationInfo?.model ?? "";
}

/**
 * Builds a stable signature for messages without chat IDs.
 * 채팅 ID가 없는 메시지에 대한 안정적인 서명을 만듭니다.
 *
 * @param message - Message to sign. 서명할 메시지입니다.
 * @returns JSON signature string. JSON 서명 문자열입니다.
 */
function fallbackSignature(message: Message): string {
  return JSON.stringify([
    message.role,
    message.data,
    message.saying ?? "",
    message.time ?? null,
    message.generationInfo?.model ?? "",
    message.isComment ?? false,
  ]);
}

/**
 * Message tree assembled from all timelines before display filtering.
 * 디스플레이 필터링 전 모든 타임라인으로부터 조립된 메시지 트리입니다.
 */
interface MessageTree {
  mutableNodes: Map<string, MutableMessageNode>;
  rootIds: string[];
  activeNodeIds: Set<string>;
  activeEdgeKeys: Set<string>;
  messageCount: number;
}

/** ID registries shared while resolving node ids for timeline messages. 타임라인 메시지의 노드 id를 해결하는 동안 공유되는 ID 레지트리입니다. */
interface NodeIdRegistry {
  stableIds: Map<string, string>;
  fallbackIds: Map<string, string>;
  generatedId: number;
}

/** Per-message input used while linking a timeline node. 타임라인 노드를 연결하는 동안 사용되는 메시지별 입력값입니다. */
interface TimelineNodeInput {
  nodeId: string;
  message: Message;
  messageIndex: number;
}

/** Display-layer result consumed by the layout stage. 레이아웃 단계가 소비하는 디스플레이 계층 결과입니다. */
interface DisplayGraphResult {
  displayNodes: Map<string, DisplayNode>;
  edges: ChatBranchEdge[];
  displayRootIds: string[];
}

/**
 * Resolves the node id for a message, creating stable or fallback ids as needed.
 * 필요에 따라 안정적 또는 대체 id를 생성하여 메시지의 노드 id를 해결합니다.
 *
 * @param message - Message being linked. 연결 중인 메시지입니다.
 * @param parentId - Parent node id, if any. 있는 경우 부모 노드 id입니다.
 * @param registry - Shared id registries. 공유 id 레지트리입니다.
 * @returns Resolved node id. 해결된 노드 id입니다.
 */
function resolveNodeId(
  message: Message,
  parentId: string | undefined,
  registry: NodeIdRegistry,
): string {
  if (message.chatId) {
    const stableId = registry.stableIds.get(message.chatId);
    if (stableId) return stableId;
    const nodeId = `message:${message.chatId}`;
    registry.stableIds.set(message.chatId, nodeId);
    return nodeId;
  }
  const fallbackKey = `${parentId ?? "__root__"}\u0000${fallbackSignature(message)}`;
  const known = registry.fallbackIds.get(fallbackKey);
  if (known) return known;
  const nodeId = `message:fallback:${registry.generatedId++}`;
  registry.fallbackIds.set(fallbackKey, nodeId);
  return nodeId;
}

/**
 * Appends a child to its parent, or records it as a root when parentless.
 * 자식을 부모에 추가하거나, 부모가 없으면 루트로 기록합니다.
 *
 * @param tree - Message tree being built. 빌드 중인 메시지 트리입니다.
 * @param parentId - Parent node id, if any. 있는 경우 부모 노드 id입니다.
 * @param childId - Child node id. 자식 노드 id입니다.
 */
function addChildToTree(
  tree: MessageTree,
  parentId: string | undefined,
  childId: string,
): void {
  if (!parentId) {
    if (!tree.rootIds.includes(childId)) tree.rootIds.push(childId);
    return;
  }
  const parent = tree.mutableNodes.get(parentId);
  if (parent && !parent.children.includes(childId)) {
    parent.children.push(childId);
  }
}

/**
 * Creates or re-parents the mutable node for a timeline message.
 * 타임라인 메시지에 대한 가변 노드를 생성하거나 부모를 재설정합니다.
 *
 * @param tree - Message tree being built. 빌드 중인 메시지 트리입니다.
 * @param parentId - Parent node id, if any. 있는 경우 부모 노드 id입니다.
 * @param input - Node id, message, and index. 노드 id, 메시지, 인덱스입니다.
 * @returns The linked mutable node. 연결된 가변 노드입니다.
 */
function linkTimelineNode(
  tree: MessageTree,
  parentId: string | undefined,
  input: TimelineNodeInput,
): MutableMessageNode {
  const { nodeId, message, messageIndex } = input;
  let node = tree.mutableNodes.get(nodeId);
  if (!node) {
    node = {
      id: nodeId,
      message,
      parentId,
      children: [],
      terminals: [],
      messageIndex,
      synthetic: false,
    };
    tree.mutableNodes.set(nodeId, node);
    addChildToTree(tree, parentId, nodeId);
  } else if (
    node.parentId === undefined &&
    parentId !== undefined &&
    node.id !== parentId
  ) {
    node.parentId = parentId;
    addChildToTree(tree, parentId, nodeId);
  }
  return node;
}

/**
 * Marks every node and edge of an active timeline path as active.
 * 활성 타임라인 경로의 모든 노드와 간선을 활성으로 표시합니다.
 *
 * @param tree - Message tree being built. 빌드 중인 메시지 트리입니다.
 * @param timeline - Active timeline. 활성 타임라인입니다.
 * @param pathIds - Node ids along the path. 경로를 따라가는 노드 id들입니다.
 */
function markTimelineActive(
  tree: MessageTree,
  timeline: ChatGraphTimeline,
  pathIds: string[],
): void {
  if (!timeline.active) return;
  pathIds.forEach((id) => tree.activeNodeIds.add(id));
  for (let index = 1; index < pathIds.length; index++) {
    tree.activeEdgeKeys.add(`${pathIds[index - 1]}\u0000${pathIds[index]}`);
  }
}

/**
 * Creates the synthetic node used when a timeline has no messages.
 * 타임라인에 메시지가 없을 때 사용되는 합성 노드를 생성합니다.
 *
 * @param tree - Message tree being built. 빌드 중인 메시지 트리입니다.
 * @param timeline - Empty timeline. 빈 타임라인입니다.
 * @returns The synthetic terminal node. 합성 터미널 노드입니다.
 */
function createEmptyTerminalNode(
  tree: MessageTree,
  timeline: ChatGraphTimeline,
): MutableMessageNode {
  const emptyId = `empty:${timeline.branchId}`;
  const node: MutableMessageNode = {
    id: emptyId,
    message: { role: "char", data: "" },
    children: [],
    terminals: [],
    messageIndex: 0,
    synthetic: true,
  };
  tree.mutableNodes.set(emptyId, node);
  tree.rootIds.push(emptyId);
  return node;
}

/**
 * Merges one timeline path into the shared message tree.
 * 하나의 타임라인 경로를 공유 메시지 트리에 병합합니다.
 *
 * @param tree - Message tree being built. 빌드 중인 메시지 트리입니다.
 * @param timeline - Timeline to merge. 병합할 타임라인입니다.
 * @param registry - Shared id registries. 공유 id 레지트리입니다.
 */
function mergeTimelinePath(
  tree: MessageTree,
  timeline: ChatGraphTimeline,
  registry: NodeIdRegistry,
): void {
  let parentId: string | undefined;
  let lastNode: MutableMessageNode | undefined;
  const pathIds: string[] = [];

  for (const [messageIndex, message] of timeline.messages.entries()) {
    const nodeId = resolveNodeId(message, parentId, registry);
    const node = linkTimelineNode(tree, parentId, {
      nodeId,
      message,
      messageIndex,
    });

    pathIds.push(nodeId);
    lastNode = node;
    parentId = nodeId;
  }

  if (!lastNode) {
    lastNode = createEmptyTerminalNode(tree, timeline);
    pathIds.push(lastNode.id);
  }

  lastNode.terminals.push({
    branchId: timeline.branchId,
    reason: timeline.reason,
    active: timeline.active,
  });

  markTimelineActive(tree, timeline, pathIds);
}

/**
 * Reconstructs a message tree from complete timeline paths. Stable chat IDs
 * merge the shared prefix; legacy ID-less messages fall back to matching only
 * beneath the same parent so unrelated parts of a chat cannot collapse.
 *
 * 완전한 타임라인 경로로부터 메시지 트리를 재구성합니다. 안정적인 채팅 ID는
 * 공유 접두사를 병합하며, 레거시로 ID가 없는 메시지는 채팅의 관련 없는
 * 부분이 병합되지 않도록 같은 부모 아래에서만 일치하도록 대체됩니다.
 */
export function buildMessageTree(timelines: ChatGraphTimeline[]): MessageTree {
  const tree: MessageTree = {
    mutableNodes: new Map(),
    rootIds: [],
    activeNodeIds: new Set(),
    activeEdgeKeys: new Set(),
    messageCount: 0,
  };
  const registry: NodeIdRegistry = {
    stableIds: new Map(),
    fallbackIds: new Map(),
    generatedId: 0,
  };

  for (const timeline of timelines) {
    mergeTimelinePath(tree, timeline, registry);
  }

  for (const node of tree.mutableNodes.values()) {
    if (!node.synthetic) tree.messageCount++;
  }
  return tree;
}

/**
 * Collects anchor nodes that must always stay rendered.
 * 항상 렌더링되어 있어야 하는 앵커 노드들을 수집합니다.
 *
 * @param tree - Message tree. 메시지 트리입니다.
 * @returns Anchor node ids. 앵커 노드 id들입니다.
 */
function collectAnchorIds(tree: MessageTree): string[] {
  const anchors: string[] = [];
  for (const node of tree.mutableNodes.values()) {
    if (
      tree.rootIds.includes(node.id) ||
      node.children.length !== 1 ||
      node.terminals.length > 0
    ) {
      anchors.push(node.id);
    }
  }
  return anchors;
}

/**
 * Collects the neighbor node ids around one node id.
 * 한 노드 id 주변의 인접 노드 id들을 수집합니다.
 *
 * @param tree - Message tree. 메시지 트리입니다.
 * @param id - Center node id. 중앙 노드 id입니다.
 * @returns Neighbor node ids. 인접 노드 id들입니다.
 */
function collectNeighborIds(tree: MessageTree, id: string): string[] {
  const node = tree.mutableNodes.get(id);
  if (!node) return [];
  const neighbors: string[] = [];
  if (node.parentId !== undefined) neighbors.push(node.parentId);
  neighbors.push(...node.children);
  return neighbors;
}

/**
 * Expands anchors through their neighborhood and returns kept node ids.
 * 앵커를 인접 영역으로 확장하여 유지할 노드 id를 반환합니다.
 *
 * @param tree - Message tree. 메시지 트리입니다.
 * @param anchors - Anchor node ids. 앵커 노드 id들입니다.
 * @param density - Density policy selecting the context radius. 컨텍스트 반경을 선택하는 밀도 정책입니다.
 * @returns Kept node ids. 유지할 노드 id들입니다.
 */
function expandAnchorNeighborhood(
  tree: MessageTree,
  anchors: string[],
  density: ChatGraphDensity,
): Set<string> {
  const keepIds = new Set<string>();
  const nearestAnchor = new Map<string, number>();
  const queue = anchors.map((id) => ({ id, distance: 0 }));
  for (let index = 0; index < queue.length; index++) {
    const { id, distance } = queue[index];
    const previousDistance = nearestAnchor.get(id);
    if (previousDistance !== undefined && previousDistance <= distance) {
      continue;
    }
    nearestAnchor.set(id, distance);
    keepIds.add(id);
    const contextRadius = density === "branches" ? 0 : CONTEXT_RADIUS;
    if (distance >= contextRadius) continue;
    for (const neighbor of collectNeighborIds(tree, id)) {
      queue.push({ id: neighbor, distance: distance + 1 });
    }
  }
  return keepIds;
}

/**
 * Computes the set of node ids kept for the given density policy.
 * 주어진 밀도 정책에 대해 유지할 노드 id 집합을 계산합니다.
 *
 * @param tree - Message tree. 메시지 트리입니다.
 * @param density - Density policy. 밀도 정책입니다.
 * @param messageCount - Non-synthetic message count. 합성 노드가 아닌 메시지 수입니다.
 * @returns Kept node ids. 유지할 노드 id들입니다.
 */
function computeKeepIds(
  tree: MessageTree,
  density: ChatGraphDensity,
  messageCount: number,
): Set<string> {
  const keepIds = new Set<string>();
  if (
    density === "all" ||
    (density === "smart" && messageCount <= LONG_CHAT_THRESHOLD)
  ) {
    for (const nodeId of tree.mutableNodes.keys()) keepIds.add(nodeId);
    return keepIds;
  }
  return expandAnchorNeighborhood(tree, collectAnchorIds(tree), density);
}

/**
 * Converts a mutable tree node into its rendered counterpart.
 * 가변 트리 노드를 렌더링된 대응 노드로 변환합니다.
 *
 * @param node - Mutable tree node. 가변 트리 노드입니다.
 * @param activeNodeIds - Ids on the active path. 활성 경로의 id들입니다.
 * @returns Rendered graph node. 렌더링된 그래프 노드입니다.
 */
function toRenderedMessage(
  node: MutableMessageNode,
  activeNodeIds: Set<string>,
): RenderedChatNode {
  const continuationCount = node.children.length + node.terminals.length;
  return {
    id: node.id,
    x: 0,
    y: 0,
    kind: "message",
    role: node.message.role,
    preview: messagePreview(node.message),
    endPreview: "",
    model: messageModel(node.message),
    isComment: node.message.isComment ?? false,
    activePath: activeNodeIds.has(node.id),
    activeTerminal: node.terminals.some((terminal) => terminal.active),
    branchPoint: continuationCount > 1,
    continuationCount,
    messageIndex: node.messageIndex,
    endMessageIndex: node.messageIndex,
    collapsedCount: 0,
    time: node.message.time,
    terminals: node.terminals,
  };
}

/**
 * Builds the display node graph, collapsing long hidden chains into summary
 * nodes while keeping edge activity flags.
 * 긴 숨김 체인을 요약 노드로 접으면서 간선 활성 플래그를 유지하여
 * 디스플레이 노드 그래프를 빌드합니다.
 */
class DisplayGraphBuilder {
  private readonly displayNodes = new Map<string, DisplayNode>();
  private readonly edges: ChatBranchEdge[] = [];
  private readonly edgeIds = new Set<string>();
  private readonly displayRootIds: string[] = [];
  private readonly visitedOriginalIds = new Set<string>();
  private readonly processedMessageIds = new Set<string>();
  private summaryId = 0;

  constructor(
    private readonly tree: MessageTree,
    private readonly keepIds: Set<string>,
    private readonly density: ChatGraphDensity,
  ) {}

  /**
   * Renders every tree root and any node missed by traversal.
   * 모든 트리 루트와 순회에서 놓친 노드를 렌더링합니다.
   *
   * @returns Display graph result. 디스플레이 그래프 결과입니다.
   */
  build(): DisplayGraphResult {
    for (const rootId of this.tree.rootIds) {
      if (!this.displayRootIds.includes(rootId)) {
        this.displayRootIds.push(rootId);
      }
      this.renderFromMessage(rootId);
    }
    for (const nodeId of this.tree.mutableNodes.keys()) {
      if (this.visitedOriginalIds.has(nodeId)) continue;
      this.displayRootIds.push(nodeId);
      this.renderFromMessage(nodeId);
    }
    return {
      displayNodes: this.displayNodes,
      edges: this.edges,
      displayRootIds: this.displayRootIds,
    };
  }

  private ensureMessage(nodeId: string): DisplayNode | undefined {
    const existing = this.displayNodes.get(nodeId);
    if (existing) return existing;
    const source = this.tree.mutableNodes.get(nodeId);
    if (!source) return undefined;
    const display = {
      node: toRenderedMessage(source, this.tree.activeNodeIds),
      children: [],
    };
    this.displayNodes.set(nodeId, display);
    return display;
  }

  private addDisplayEdge(from: string, to: string, active: boolean): void {
    const edgeId = `${from}\u0000${to}`;
    if (this.edgeIds.has(edgeId)) return;
    this.edgeIds.add(edgeId);
    this.displayNodes.get(from)?.children.push(to);
    this.edges.push({ from, to, active });
  }

  private originalEdgeActive(from: string, to: string): boolean {
    return this.tree.activeEdgeKeys.has(`${from}\u0000${to}`);
  }

  private pathIsActive(ids: string[]): boolean {
    for (let index = 1; index < ids.length; index++) {
      if (!this.originalEdgeActive(ids[index - 1], ids[index])) return false;
    }

    return ids.length > 1;
  }

  /**
   * Skips hidden chains below a child and links them to the display graph.
   * 자식 아래 숨김 체인을 건너뛰고 디스플레이 그래프에 연결합니다.
   *
   * @param parentId - Display parent node id. 디스플레이 부모 노드 id입니다.
   * @param directChildId - First child id in the tree. 트리의 첫 번째 자식 id입니다.
   * @returns Visible target node id. 보이는 대상 노드 id입니다.
   */
  private resolveChildTarget(parentId: string, directChildId: string): string {
    const hiddenIds: string[] = [];
    let targetId = directChildId;
    while (!this.keepIds.has(targetId)) {
      hiddenIds.push(targetId);
      this.visitedOriginalIds.add(targetId);
      const hidden = this.tree.mutableNodes.get(targetId);
      if (!hidden || hidden.children.length !== 1) break;
      targetId = hidden.children[0];
    }
    this.visitedOriginalIds.add(targetId);
    this.ensureMessage(targetId);

    const collapseThreshold =
      this.density === "branches" ? 1 : MIN_COLLAPSED_RUN;
    if (hiddenIds.length >= collapseThreshold) {
      this.addSummaryNode(parentId, hiddenIds, targetId);
    } else {
      this.linkHiddenChain(parentId, hiddenIds, targetId);
    }
    return targetId;
  }

  private addSummaryNode(
    parentId: string,
    hiddenIds: string[],
    targetId: string,
  ): void {
    const first = this.tree.mutableNodes.get(hiddenIds[0]);
    const last = this.tree.mutableNodes.get(hiddenIds[hiddenIds.length - 1]);
    if (!first || !last) return;
    const id = `summary:${this.summaryId++}`;
    const pathIds = [parentId, ...hiddenIds, targetId];
    this.displayNodes.set(id, {
      node: {
        id,
        x: 0,
        y: 0,
        kind: "summary",
        preview: messagePreview(first.message),
        endPreview: messagePreview(last.message),
        model: "",
        isComment: false,
        activePath: hiddenIds.every((hiddenId) =>
          this.tree.activeNodeIds.has(hiddenId),
        ),
        activeTerminal: false,
        branchPoint: false,
        continuationCount: 1,
        messageIndex: first.messageIndex,
        endMessageIndex: last.messageIndex,
        collapsedCount: hiddenIds.length,
        terminals: [],
      },
      children: [],
    });
    const active = this.pathIsActive(pathIds);
    this.addDisplayEdge(parentId, id, active);
    this.addDisplayEdge(id, targetId, active);
  }

  private linkHiddenChain(
    parentId: string,
    hiddenIds: string[],
    targetId: string,
  ): void {
    let previousId = parentId;
    for (const hiddenId of hiddenIds) {
      this.ensureMessage(hiddenId);
      this.addDisplayEdge(
        previousId,
        hiddenId,
        this.originalEdgeActive(previousId, hiddenId),
      );
      previousId = hiddenId;
    }
    this.addDisplayEdge(
      previousId,
      targetId,
      this.originalEdgeActive(previousId, targetId),
    );
  }

  private renderFromMessage(startNodeId: string): void {
    // Iterative traversal: long linear chats must not grow the call stack.
    const renderStack: string[] = [startNodeId];
    while (renderStack.length > 0) {
      const nodeId = renderStack.pop();
      if (nodeId === undefined) continue;
      this.visitedOriginalIds.add(nodeId);
      this.ensureMessage(nodeId);
      if (this.processedMessageIds.has(nodeId)) continue;
      this.processedMessageIds.add(nodeId);
      const source = this.tree.mutableNodes.get(nodeId);
      if (!source) continue;

      const nextIds: string[] = [];
      for (const directChildId of source.children) {
        nextIds.push(this.resolveChildTarget(nodeId, directChildId));
      }
      // Reverse so pop() visits targets in the original child order (DFS).
      for (let index = nextIds.length - 1; index >= 0; index--) {
        renderStack.push(nextIds[index]);
      }
    }
  }
}

/**
 * Builds a chat branch graph from complete timeline paths.
 * 완전한 타임라인 경로로부터 채팅 분기 그래프를 빌드합니다.
 *
 * @param timelines - Chat timelines to merge. 병합할 채팅 타임라인들입니다.
 * @param options - Graph build options. 그래프 빌드 옵션입니다.
 * @returns Rendered chat branch graph. 렌더링된 채팅 분기 그래프입니다.
 */
export function buildChatMessageGraph(
  timelines: ChatGraphTimeline[],
  options: ChatGraphBuildOptions = {},
): ChatBranchGraph {
  if (timelines.length === 0) {
    return {
      nodes: [],
      edges: [],
      columns: 0,
      rows: 0,
      timelineCount: timelines.length,
      messageCount: 0,
      collapsedMessageCount: 0,
    };
  }

  const tree = buildMessageTree(timelines);
  const density = options.density ?? "smart";
  const keepIds = computeKeepIds(tree, density, tree.messageCount);
  const display = new DisplayGraphBuilder(tree, keepIds, density).build();

  const layoutInput: GraphLayoutInput = {
    displayNodes: display.displayNodes,
    displayRootIds: display.displayRootIds,
    edges: display.edges,
    timelineCount: timelines.length,
    messageCount: tree.messageCount,
  };
  return buildChatMessageGraphLayout(layoutInput);
}