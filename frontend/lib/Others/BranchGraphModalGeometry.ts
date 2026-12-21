import type {
  ChatGraphLaneLayout,
  ChatGraphRowLayout,
  RenderedChatNode,
} from "src/ts/gui/branches";

/** Supported visual layouts for the branch graph modal. 분기 그래프 모달이 지원하는 시각적 레이아웃입니다. */
export type BranchGraphLayout = "tree" | "timeline" | "git" | "radial";

/** Layout measurements shared while positioning graph nodes. 그래프 노드 배치 중 공유되는 레이아웃 치수입니다. */
export interface BranchGraphLayoutMetrics {
  padding: number;
  cardWidth: number;
  cardHeight: number;
  gapX: number;
  gapY: number;
  graphWidth: number;
  graphHeight: number;
  columns: number;
}

/** Precomputed graph data used by node and edge geometry helpers. 노드 및 간선 기하 도우미가 사용하는 사전 계산된 그래프 데이터입니다. */
export interface BranchGraphLayoutContext {
  metrics: BranchGraphLayoutMetrics;
  packedLanes: ChatGraphLaneLayout;
  gitRows: ChatGraphRowLayout;
}

/** Absolute canvas position for one graph node. 그래프 노드 하나의 절대 캔버스 위치입니다. */
export interface BranchGraphPoint {
  left: number;
  top: number;
}

/** SVG path and endpoint coordinates for one graph edge. 그래프 간선 하나의 SVG 경로와 끝점 좌표입니다. */
export interface BranchGraphEdgeGeometry {
  path: string;
  x2: number;
  y2: number;
}

/**
 * Computes a node position for the active graph layout.
 * 활성 그래프 레이아웃에 대한 노드 위치를 계산합니다.
 *
 * @param node - Rendered graph node. 렌더링된 그래프 노드입니다.
 * @param layout - Active layout mode. 활성 레이아웃 모드입니다.
 * @param context - Precomputed layout measurements and lane data. 사전 계산된 레이아웃 치수 및 레인 데이터입니다.
 * @returns Node canvas position. 노드 캔버스 위치입니다.
 */
export function getBranchGraphNodePosition(
  node: RenderedChatNode,
  layout: BranchGraphLayout,
  context: BranchGraphLayoutContext,
): BranchGraphPoint {
  const { metrics, packedLanes, gitRows } = context;
  if (layout === "timeline") {
    const lane = packedLanes.laneByNodeId.get(node.id) ?? 0;
    return {
      left: metrics.padding + node.y * (metrics.cardWidth + metrics.gapX),
      top: metrics.padding + lane * (metrics.cardHeight + metrics.gapY),
    };
  }
  if (layout === "git") {
    const lane = packedLanes.laneByNodeId.get(node.id) ?? 0;
    const row = gitRows.rowByNodeId.get(node.id) ?? 0;
    return {
      left: metrics.padding + lane * (metrics.cardWidth + metrics.gapX),
      top: metrics.padding + row * (metrics.cardHeight + metrics.gapY),
    };
  }
  if (layout === "radial") {
    const centerX = metrics.graphWidth / 2;
    const centerY = metrics.graphHeight / 2;
    if (node.y === 0) {
      return {
        left: centerX - metrics.cardWidth / 2,
        top: centerY - metrics.cardHeight / 2,
      };
    }
    const angle =
      -Math.PI / 2 +
      (node.x / Math.max(1, metrics.columns - 1)) * Math.PI * 2;
    const radius = node.y * 190;
    return {
      left: centerX + Math.cos(angle) * radius - metrics.cardWidth / 2,
      top: centerY + Math.sin(angle) * radius - metrics.cardHeight / 2,
    };
  }
  return {
    left: metrics.padding + node.x * (metrics.cardWidth + metrics.gapX),
    top: metrics.padding + node.y * (metrics.cardHeight + metrics.gapY),
  };
}

/**
 * Computes the SVG path connecting two graph nodes for the active layout.
 * 활성 레이아웃에 대해 두 그래프 노드를 연결하는 SVG 경로를 계산합니다.
 *
 * @param from - Source graph node. 시작 그래프 노드입니다.
 * @param to - Target graph node. 대상 그래프 노드입니다.
 * @param layout - Active layout mode. 활성 레이아웃 모드입니다.
 * @param context - Precomputed layout measurements and lane data. 사전 계산된 레이아웃 치수 및 레인 데이터입니다.
 * @returns Edge path and endpoint coordinates. 간선 경로와 끝점 좌표입니다.
 */
export function getBranchGraphEdgeGeometry(
  from: RenderedChatNode,
  to: RenderedChatNode,
  layout: BranchGraphLayout,
  context: BranchGraphLayoutContext,
): BranchGraphEdgeGeometry {
  const { metrics } = context;
  const fromPos = getBranchGraphNodePosition(from, layout, context);
  const toPos = getBranchGraphNodePosition(to, layout, context);
  if (layout === "git") {
    return getGitEdgeGeometry(fromPos, toPos, metrics);
  }
  if (layout === "timeline") {
    const x1 = fromPos.left + metrics.cardWidth;
    const y1 = fromPos.top + metrics.cardHeight / 2;
    const x2 = toPos.left;
    const y2 = toPos.top + metrics.cardHeight / 2;
    const midX = (x1 + x2) / 2;
    return {
      path: `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`,
      x2,
      y2,
    };
  }
  if (layout === "radial") {
    const x1 = fromPos.left + metrics.cardWidth / 2;
    const y1 = fromPos.top + metrics.cardHeight / 2;
    const x2 = toPos.left + metrics.cardWidth / 2;
    const y2 = toPos.top + metrics.cardHeight / 2;
    return { path: `M ${x1} ${y1} L ${x2} ${y2}`, x2, y2 };
  }
  const x1 = fromPos.left + metrics.cardWidth / 2;
  const y1 = fromPos.top + metrics.cardHeight;
  const x2 = toPos.left + metrics.cardWidth / 2;
  const y2 = toPos.top;
  const midY = (y1 + y2) / 2;
  return {
    path: `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`,
    x2,
    y2,
  };
}

/**
 * Computes an orthogonal git-style edge with rounded corners.
 * 둥근 모서리가 있는 직교 git 스타일 간선을 계산합니다.
 *
 * @param fromPos - Source node position. 시작 노드 위치입니다.
 * @param toPos - Target node position. 대상 노드 위치입니다.
 * @param metrics - Layout measurements. 레이아웃 치수입니다.
 * @returns Edge path and endpoint coordinates. 간선 경로와 끝점 좌표입니다.
 */
function getGitEdgeGeometry(
  fromPos: BranchGraphPoint,
  toPos: BranchGraphPoint,
  metrics: BranchGraphLayoutMetrics,
): BranchGraphEdgeGeometry {
  const x1 = fromPos.left + metrics.cardWidth / 2;
  const y1 = fromPos.top + metrics.cardHeight;
  const x2 = toPos.left + metrics.cardWidth / 2;
  const y2 = toPos.top;
  if (Math.abs(x2 - x1) < 0.5) {
    return { path: `M ${x1} ${y1} L ${x1} ${y2}`, x2, y2 };
  }
  const yTurn = y2 - metrics.gapY / 2;
  const radius = Math.max(
    2,
    Math.min(
      12,
      Math.abs(x2 - x1) / 2,
      (yTurn - y1) / 2,
      (y2 - yTurn) / 2,
    ),
  );
  const sweep = x2 > x1 ? 1 : 0;
  const turnX1 = x1 + (x2 > x1 ? radius : -radius);
  const turnX2 = x2 + (x2 > x1 ? -radius : radius);
  return {
    path: `M ${x1} ${y1} L ${x1} ${yTurn - radius} A ${radius} ${radius} 0 0 ${sweep} ${turnX1} ${yTurn} L ${turnX2} ${yTurn} A ${radius} ${radius} 0 0 ${sweep} ${x2} ${yTurn + radius} L ${x2} ${y2}`,
    x2,
    y2,
  };
}
