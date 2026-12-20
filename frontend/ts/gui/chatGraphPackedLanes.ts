import type {
  ChatBranchGraph,
  ChatGraphLaneLayout,
  RenderedChatNode,
} from "./chatGraphTypes";

/**
 * Chain of nodes packed into a single lane during lane assignment.
 * 레인 할당 중 하나의 레인에 패킹되는 노드 체인입니다.
 */
interface PackedChain {
  nodeIds: string[];
  start: number;
  end: number;
  forkChildren: string[];
}

/** Child edge candidate used while walking chains. 체인을 순회할 때 사용되는 자식 간선 후보입니다. */
interface ChainChild {
  id: string;
  active: boolean;
}

/** Mutable state shared while building chains. 체인 빌드 중 공유되는 가변 상태입니다. */
interface ChainBuildContext {
  nodeById: Map<string, RenderedChatNode>;
  children: Map<string, ChainChild[]>;
  incoming: Set<string>;
  chains: PackedChain[];
  chainIdByNodeId: Map<string, number>;
  pending: string[];
  flowOf: (node: RenderedChatNode) => number;
}

/** Time interval occupied by a chain inside one lane. 한 레인에서 체인이 차지하는 시간 구간입니다. */
interface LaneInterval {
  start: number;
  end: number;
}

/** Chain paired with its original insertion index for stable ordering. 안정적 순서를 위해 원래 삽입 인덱스와 짝지어진 체인입니다. */
interface OrderedChain {
  chain: PackedChain;
  index: number;
}

/**
 * Picks the primary successor child: the active one, else the first.
 * 주요 후속 자식을 선택: 활성 자식이 없으면 첫 번째 자식을 사용합니다.
 *
 * @param childEdges - Child edge candidates. 자식 간선 후보들입니다.
 * @returns Primary child, if any. 있는 경우 주요 자식입니다.
 */
function resolvePrimaryChild(childEdges: ChainChild[]): ChainChild | undefined {
  const found = childEdges.find((child) => child.active);
  return found ?? (childEdges.length > 0 ? childEdges[0] : undefined);
}

/**
 * Collects children of the chain that become separate fork chains.
 * 체인의 자식 중 별도 분기 체인이 되는 것들을 수집합니다.
 *
 * @param ctx - Shared chain build context. 공유 체인 빌드 컨텍스트입니다.
 * @param chain - Chain collecting forks. 분기를 수집할 체인입니다.
 * @param childEdges - Child edge candidates. 자식 간선 후보들입니다.
 * @param primary - Primary child to skip. 건너뛸 주요 자식입니다.
 */
function collectForkChildren(
  ctx: ChainBuildContext,
  chain: PackedChain,
  childEdges: ChainChild[],
  primary: ChainChild | undefined,
): void {
  for (const child of childEdges) {
    if (primary && child.id === primary.id) continue;
    if (!ctx.chainIdByNodeId.has(child.id)) chain.forkChildren.push(child.id);
  }
}

/**
 * Resolves the next unvisited node id continuing the chain.
 * 체인을 이어서 진행할 미방문 다음 노드 id를 해결합니다.
 *
 * @param ctx - Shared chain build context. 공유 체인 빌드 컨텍스트입니다.
 * @param primary - Primary child candidate. 주요 자식 후보입니다.
 * @returns Next node id, or `undefined` to end the chain. 체인 종료를 나타내는 `undefined` 또는 다음 노드 id입니다.
 */
function nextChainId(
  ctx: ChainBuildContext,
  primary: ChainChild | undefined,
): string | undefined {
  if (primary === undefined) return undefined;
  if (ctx.chainIdByNodeId.has(primary.id)) return undefined;
  return primary.id;
}

/**
 * Builds one chain starting at `startId`, claiming unvisited successor nodes.
 * `startId`에서 시작하는 체인 하나를 빌드하고, 아직 방문하지 않은 후속 노드를 확보합니다.
 *
 * @param ctx - Shared chain build context. 공유 체인 빌드 컨텍스트입니다.
 * @param startId - Node id where the chain starts. 체인이 시작하는 노드 id입니다.
 */
function buildChain(ctx: ChainBuildContext, startId: string): void {
  if (ctx.chainIdByNodeId.has(startId)) return;
  const chain: PackedChain = {
    nodeIds: [],
    start: Number.POSITIVE_INFINITY,
    end: Number.NEGATIVE_INFINITY,
    forkChildren: [],
  };
  let currentId: string | undefined = startId;
  while (currentId !== undefined && !ctx.chainIdByNodeId.has(currentId)) {
    ctx.chainIdByNodeId.set(currentId, ctx.chains.length);
    chain.nodeIds.push(currentId);
    const node = ctx.nodeById.get(currentId);
    if (!node) {
      currentId = undefined;
      continue;
    }
    const flow = ctx.flowOf(node);
    chain.start = Math.min(chain.start, flow);
    chain.end = Math.max(chain.end, flow);
    const childEdges: ChainChild[] = ctx.children.get(currentId) ?? [];
    const primary = resolvePrimaryChild(childEdges);
    collectForkChildren(ctx, chain, childEdges, primary);
    currentId = nextChainId(ctx, primary);
  }
  ctx.chains.push(chain);
  ctx.pending.push(...chain.forkChildren);
}

/**
 * Seeds chains from root nodes and drains fork children into new chains.
 * 루트 노드에서 체인을 시작하고 분기 자식을 새 체인으로 소진합니다.
 *
 * @param ctx - Shared chain build context. 공유 체인 빌드 컨텍스트입니다.
 * @param graph - Source chat graph. 원본 채팅 그래프입니다.
 */
function seedChains(ctx: ChainBuildContext, graph: ChatBranchGraph): void {
  for (const node of graph.nodes) {
    if (!ctx.incoming.has(node.id)) buildChain(ctx, node.id);
    while (ctx.pending.length > 0) {
      const nextId = ctx.pending.shift();
      if (nextId === undefined) break;
      buildChain(ctx, nextId);
    }
  }
  for (const node of graph.nodes) {
    if (!ctx.chainIdByNodeId.has(node.id)) buildChain(ctx, node.id);
  }
}

/**
 * Writes lane numbers back to every node of every chain.
 * 모든 체인의 모든 노드에 레인 번호를 기록합니다.
 *
 * @param chains - All built chains. 빌드된 모든 체인입니다.
 * @param laneOfChain - Chain index to lane map. 체인 인덱스에서 레인 매핑입니다.
 * @param laneByNodeId - Output node id to lane map. 출력 노드 id에서 레인 매핑입니다.
 */
function applyLanesToNodes(
  chains: PackedChain[],
  laneOfChain: Map<number, number>,
  laneByNodeId: Map<string, number>,
): void {
  for (const [index, chain] of chains.entries()) {
    const lane = laneOfChain.get(index) ?? 0;
    for (const nodeId of chain.nodeIds) laneByNodeId.set(nodeId, lane);
  }
}

/**
 * Checks whether a chain overlaps any occupied interval inside a lane.
 * 체인이 레인 내 차지된 구간과 겹치는지 확인합니다.
 *
 * @param intervals - Occupied intervals of the lane. 레인의 차지된 구간들입니다.
 * @param chain - Chain to test. 테스트할 체인입니다.
 * @returns Whether an overlap exists. 겹침이 있으면 `true`입니다.
 */
function laneOverlaps(intervals: LaneInterval[], chain: PackedChain): boolean {
  for (const interval of intervals) {
    if (interval.start > chain.end) return false;
    if (interval.end >= chain.start) return true;
  }
  return false;
}

/**
 * Finds the first lane whose intervals do not overlap the chain.
 * 체인과 겹치지 않는 구간을 가진 첫 번째 레인을 찾습니다.
 *
 * @param laneIntervals - Occupied intervals per lane. 레인별 차지된 구간들입니다.
 * @param chain - Chain looking for a lane. 레인을 찾는 체인입니다.
 * @returns First free lane index. 첫 번째 빈 레인 인덱스입니다.
 */
function findFreeLane(
  laneIntervals: LaneInterval[][],
  chain: PackedChain,
): number {
  let lane = 0;
  for (; lane < laneIntervals.length; lane++) {
    if (!laneOverlaps(laneIntervals[lane], chain)) break;
  }
  return lane;
}

/**
 * Orders chains by start flow and moves the active chain to the front.
 * 체인을 시작 플로우 기준으로 정렬하고 활성 체인을 맨 앞으로 옮깁니다.
 *
 * @param chains - All built chains. 빌드된 모든 체인입니다.
 * @param chainIdByNodeId - Node id to chain id map. 노드 id에서 체인 id 매핑입니다.
 * @param graph - Source chat graph. 원본 채팅 그래프입니다.
 * @returns Ordered chain entries. 정렬된 체인 항목들입니다.
 */
function orderChains(
  chains: PackedChain[],
  chainIdByNodeId: Map<string, number>,
  graph: ChatBranchGraph,
): OrderedChain[] {
  const activeTerminal = graph.nodes.find((node) => node.activeTerminal);
  const activeChainId = activeTerminal
    ? chainIdByNodeId.get(activeTerminal.id)
    : undefined;
  const ordered = chains
    .map((chain, index) => ({ chain, index }))
    .sort((a, b) => a.chain.start - b.chain.start || a.index - b.index);
  if (activeChainId !== undefined) {
    const activePosition = ordered.findIndex(
      (entry) => entry.index === activeChainId,
    );
    if (activePosition > 0) {
      const [activeEntry] = ordered.splice(activePosition, 1);
      ordered.unshift(activeEntry);
    }
  }
  return ordered;
}

/**
 * Assigns a lane to every ordered chain, reusing overlapping-free lanes.
 * 모든 정렬된 체인에 레인을 할당하며, 겹침 없는 레인을 재사용합니다.
 *
 * @param ordered - Ordered chain entries. 정렬된 체인 항목들입니다.
 * @param laneIntervals - Mutable per-lane interval storage. 가변 레인별 구간 저장소입니다.
 * @returns Chain index to lane number map. 체인 인덱스에서 레인 번호 매핑입니다.
 */
function assignLaneNumbers(
  ordered: OrderedChain[],
  laneIntervals: LaneInterval[][],
): Map<number, number> {
  const laneOfChain = new Map<number, number>();
  for (const { chain, index } of ordered) {
    const lane = findFreeLane(laneIntervals, chain);
    const intervals = laneIntervals[lane] ?? [];
    const insertAt = intervals.findIndex(
      (interval) => interval.start > chain.start,
    );
    if (insertAt === -1) intervals.push({ start: chain.start, end: chain.end });
    else {
      intervals.splice(insertAt, 0, {
        start: chain.start,
        end: chain.end,
      });
    }

    laneIntervals[lane] = intervals;
    laneOfChain.set(index, lane);
  }
  return laneOfChain;
}

/**
 * Lane assignment with reuse: the active path keeps lane 0 while every other
 * branch chain claims the first lane whose occupied flow interval does not
 * overlap it, so branches scattered across the chat share lanes instead of
 * each stretching the canvas with a mostly-empty lane.
 *
 * 재사용 방식의 레인 할당: 활성 경로는 레인 0을 유지하고, 다른 모든 분기
 * 체인은 자신과 흐름 구간이 겹치지 않는 첫 번째 레인을 차지하여, 채팅
 * 전체에 흩어진 분기들이 각각 거의 빈 레인으로 캔버스를 늘리지 않고
 * 레인을 공유합니다.
 */
export function buildChatGraphPackedLanes(
  graph: ChatBranchGraph,
  flowOf: (node: RenderedChatNode) => number,
): ChatGraphLaneLayout {
  const laneByNodeId = new Map<string, number>();
  if (graph.nodes.length === 0) return { laneByNodeId, columns: 1 };

  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const children = new Map<string, ChainChild[]>();
  const incoming = new Set<string>();
  for (const edge of graph.edges) {
    const siblings = children.get(edge.from) ?? [];
    siblings.push({ id: edge.to, active: edge.active });
    children.set(edge.from, siblings);
    incoming.add(edge.to);
  }

  const ctx: ChainBuildContext = {
    nodeById,
    children,
    incoming,
    chains: [],
    chainIdByNodeId: new Map(),
    pending: [],
    flowOf,
  };

  seedChains(ctx, graph);

  const ordered = orderChains(ctx.chains, ctx.chainIdByNodeId, graph);
  const laneIntervals: LaneInterval[][] = [];
  const laneOfChain = assignLaneNumbers(ordered, laneIntervals);
  applyLanesToNodes(ctx.chains, laneOfChain, laneByNodeId);

  return { laneByNodeId, columns: Math.max(1, laneIntervals.length) };
}