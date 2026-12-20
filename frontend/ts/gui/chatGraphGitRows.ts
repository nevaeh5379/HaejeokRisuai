import type {
  ChatBranchEdge,
  ChatBranchGraph,
  ChatGraphRowLayout,
  RenderedChatNode,
} from "./chatGraphTypes";

/**
 * Heap candidate carrying ordering keys for git-log row assignment.
 * git-log 행 할당을 위한 정렬 키를 가진 힙 후보입니다.
 */
interface GitRowCandidate {
  id: string;
  time: number;
  active: number;
  order: number;
}

/** Adjacency state used for topological row ordering. 위상 정렬 행 순서에 사용되는 인접 상태입니다. */
interface GitRowGraph {
  children: Map<string, string[]>;
  indegree: Map<string, number>;
  parentOf: Map<string, string>;
}

/**
 * Compares two heap candidates by time, active flag, then insertion order.
 * 두 힙 후보를 시간, 활성 플래그, 삽입 순서 순으로 비교합니다.
 *
 * @param a - First candidate. 첫 번째 후보입니다.
 * @param b - Second candidate. 두 번째 후보입니다.
 * @returns Whether `a` sorts before `b`. `a`가 `b` 앞에 오면 `true`입니다.
 */
function compareCandidates(a: GitRowCandidate, b: GitRowCandidate): boolean {
  if (a.time !== b.time) return a.time < b.time;
  if (a.active !== b.active) return a.active < b.active;
  return a.order < b.order;
}

/**
 * Min-heap emitting candidates in comparator order.
 * 비교자 순서로 후보를 방출하는 최소 힙입니다.
 */
class CandidateHeap {
  private readonly candidates: GitRowCandidate[] = [];

  constructor(
    private readonly less: (a: GitRowCandidate, b: GitRowCandidate) => boolean,
  ) {}

  /** Current number of queued candidates. 대기 중인 후보의 현재 수입니다. */
  size(): number {
    return this.candidates.length;
  }

  /**
   * Inserts a candidate and sifts it up to the heap root.
   * 후보를 삽입하고 힙 루트까지 sift-up 합니다.
   *
   * @param candidate - Candidate to insert. 삽입할 후보입니다.
   */
  push(candidate: GitRowCandidate): void {
    this.candidates.push(candidate);
    let index = this.candidates.length - 1;
    while (index > 0) {
      const parentIndex = (index - 1) >> 1;
      if (this.less(this.candidates[parentIndex], this.candidates[index])) break;
      [this.candidates[parentIndex], this.candidates[index]] = [
        this.candidates[index],
        this.candidates[parentIndex],
      ];
      index = parentIndex;
    }
  }

  /**
   * Removes and returns the smallest candidate.
   * 가장 작은 후보를 제거하여 반환합니다.
   *
   * @returns The former heap root. 이전 힙 루트입니다.
   */
  pop(): GitRowCandidate {
    const top = this.candidates[0];
    const last = this.candidates.pop();
    if (last !== undefined && this.candidates.length > 0) {
      this.candidates[0] = last;
      this.siftDown();
    }
    return top;
  }

  private siftDown(): void {
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (
        left < this.candidates.length &&
        this.less(this.candidates[left], this.candidates[smallest])
      ) {
        smallest = left;
      }
      if (
        right < this.candidates.length &&
        this.less(this.candidates[right], this.candidates[smallest])
      ) {
        smallest = right;
      }
      if (smallest === index) break;
      [this.candidates[smallest], this.candidates[index]] = [
        this.candidates[index],
        this.candidates[smallest],
      ];
      index = smallest;
    }
  }
}

/**
 * Builds the adjacency map, indegrees, and first-parent map from edges.
 * 간선으로부터 인접 맵, 진입 차수, 최초 부모 맵을 빌드합니다.
 *
 * @param nodes - Graph nodes. 그래프 노드들입니다.
 * @param edges - Graph edges. 그래프 간선들입니다.
 * @returns Adjacency state for row ordering. 행 순서를 위한 인접 상태입니다.
 */
function buildGitRowGraph(
  nodes: RenderedChatNode[],
  edges: ChatBranchEdge[],
): GitRowGraph {
  const children = new Map<string, string[]>();
  const indegree = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  const parentOf = new Map<string, string>();
  for (const edge of edges) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue;
    const siblings = children.get(edge.from) ?? [];
    siblings.push(edge.to);
    children.set(edge.from, siblings);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    if (!parentOf.has(edge.to)) parentOf.set(edge.to, edge.from);
  }
  return { children, indegree, parentOf };
}

/**
 * Computes sort times from node timestamps, falling back to parent time + 1.
 * 노드 타임스탬프에서 정렬 시간을 계산하며, 없으면 부모 시간 + 1을 사용합니다.
 *
 * @param nodes - Graph nodes. 그래프 노드들입니다.
 * @param parentOf - First parent map. 최초 부모 맵입니다.
 * @returns Node id to effective time map. 노드 id에서 유효 시간 매핑입니다.
 */
function computeEffectiveTimes(
  nodes: RenderedChatNode[],
  parentOf: Map<string, string>,
): Map<string, number> {
  const effectiveTime = new Map<string, number>();
  for (const node of nodes) {
    if (node.time !== undefined) {
      effectiveTime.set(node.id, node.time);
      continue;
    }
    const parentId = parentOf.get(node.id);
    const parentTime =
      parentId === undefined ? undefined : effectiveTime.get(parentId);
    effectiveTime.set(node.id, parentTime === undefined ? 0 : parentTime + 1);
  }
  return effectiveTime;
}

/**
 * Creates a heap candidate for one node id.
 * 한 노드 id에 대한 힙 후보를 생성합니다.
 *
 * @param id - Node id. 노드 id입니다.
 * @param nodeById - Node lookup map. 노드 조회 맵입니다.
 * @param orderById - Insertion order map. 삽입 순서 맵입니다.
 * @param effectiveTime - Effective time map. 유효 시간 맵입니다.
 * @returns Heap candidate. 힙 후보입니다.
 */
function makeCandidate(
  id: string,
  nodeById: Map<string, RenderedChatNode>,
  orderById: Map<string, number>,
  effectiveTime: Map<string, number>,
): GitRowCandidate {
  return {
    id,
    time: effectiveTime.get(id) ?? 0,
    active: nodeById.get(id)?.activePath ? 0 : 1,
    order: orderById.get(id) ?? 0,
  };
}

/** Context shared while assigning git-log rows. git-log 행 할당 중 공유되는 컨텍스트입니다. */
interface RowOrderingContext {
  children: Map<string, string[]>;
  indegree: Map<string, number>;
  candidates: CandidateHeap;
  nodeById: Map<string, RenderedChatNode>;
  orderById: Map<string, number>;
  effectiveTime: Map<string, number>;
}

/**
 * Decrements a child's indegree and queues it once all parents are placed.
 * 자식의 진입 차수를 감소시키고 모든 부모가 배치되면 대기열에 추가합니다.
 *
 * @param ctx - Row ordering context. 행 순서 컨텍스트입니다.
 * @param childId - Child node id. 자식 노드 id입니다.
 */
function relaxChild(ctx: RowOrderingContext, childId: string): void {
  const remaining = (ctx.indegree.get(childId) ?? 0) - 1;
  ctx.indegree.set(childId, remaining);
  if (remaining === 0) {
    ctx.candidates.push(
      makeCandidate(childId, ctx.nodeById, ctx.orderById, ctx.effectiveTime),
    );
  }
}

/**
 * Git log --graph row assignment: every node occupies its own row, ordered by
 * message time when available (falling back to topological depth + insertion
 * order), while parents always precede their children.
 *
 * git log --graph 행 할당: 모든 노드는 각각 자신의 행을 차지하며, 가능하면
 * 메시지 시간 순으로 정렬되고(불가 시 위상 깊이 + 삽입 순서로 대체), 부모는
 * 항상 자식보다 앞에 옵니다.
 */
export function buildChatGraphGitRows(
  graph: ChatBranchGraph,
): ChatGraphRowLayout {
  const nodes = graph.nodes;
  const rowByNodeId = new Map<string, number>();
  if (nodes.length === 0) return { rowByNodeId, rows: 0 };

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const orderById = new Map(nodes.map((node, index) => [node.id, index]));
  const { children, indegree, parentOf } = buildGitRowGraph(
    nodes,
    graph.edges,
  );
  const effectiveTime = computeEffectiveTimes(nodes, parentOf);
  const ctx: RowOrderingContext = {
    children,
    indegree,
    candidates: new CandidateHeap(compareCandidates),
    nodeById,
    orderById,
    effectiveTime,
  };

  for (const node of nodes) {
    if ((indegree.get(node.id) ?? 0) === 0) {
      ctx.candidates.push(
        makeCandidate(node.id, nodeById, orderById, effectiveTime),
      );
    }
  }

  let rows = 0;
  while (ctx.candidates.size() > 0) {
    const { id } = ctx.candidates.pop();
    rowByNodeId.set(id, rows++);
    for (const childId of children.get(id) ?? []) {
      relaxChild(ctx, childId);
    }
  }
  for (const node of nodes) {
    if (!rowByNodeId.has(node.id)) rowByNodeId.set(node.id, rows++);
  }

  return { rowByNodeId, rows };
}