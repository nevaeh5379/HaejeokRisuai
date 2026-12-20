import type {
  ChatBranchReason,
  Message,
} from "@risuai/protocol/domain/database.ts";

/**
 * Terminal (branch end) attached to a rendered chat graph node.
 * 렌더링된 채팅 그래프 노드에 부착되는 터미널(분기 끝)입니다.
 */
export interface ChatGraphTerminal {
  branchId: string;
  reason: "root" | ChatBranchReason;
  active: boolean;
}

/**
 * Node rendered in the chat branch graph visualization.
 * 채팅 분기 그래프 시각화에 렌더링되는 노드입니다.
 */
export interface RenderedChatNode {
  id: string;
  x: number;
  y: number;
  kind: "message" | "summary";
  role?: Message["role"];
  preview: string;
  endPreview: string;
  model: string;
  isComment: boolean;
  activePath: boolean;
  activeTerminal: boolean;
  branchPoint: boolean;
  continuationCount: number;
  messageIndex: number;
  endMessageIndex: number;
  collapsedCount: number;
  time?: number;
  terminals: ChatGraphTerminal[];
}

/**
 * Directed edge between two rendered chat graph nodes.
 * 렌더링된 두 채팅 그래프 노드 사이의 방향성 간선입니다.
 */
export interface ChatBranchEdge {
  from: string;
  to: string;
  active: boolean;
}

/**
 * Fully laid-out chat branch graph ready for rendering.
 * 렌더링 준비가 된 완전히 배치된 채팅 분기 그래프입니다.
 */
export interface ChatBranchGraph {
  nodes: RenderedChatNode[];
  edges: ChatBranchEdge[];
  columns: number;
  rows: number;
  timelineCount: number;
  messageCount: number;
  collapsedMessageCount: number;
}

/**
 * One persisted or live chat timeline feeding the graph builder.
 * 그래프 빌더에 입력되는 하나의 저장된 또는 라이브 채팅 타임라인입니다.
 */
export interface ChatGraphTimeline {
  branchId: string;
  reason: "root" | ChatBranchReason;
  active: boolean;
  messages: Message[];
}

/** Node density policy applied while building the graph. 그래프 빌드 중 적용되는 노드 밀도 정책입니다. */
export type ChatGraphDensity = "smart" | "all" | "branches";

/** Options accepted by the chat graph builders. 채팅 그래프 빌더들이 받는 옵션입니다. */
export interface ChatGraphBuildOptions {
  density?: ChatGraphDensity;
}

/**
 * Lane assignment result mapping node ids to packed lanes.
 * 노드 id를 패킹된 레인에 매핑하는 결과입니다.
 */
export interface ChatGraphLaneLayout {
  laneByNodeId: Map<string, number>;
  columns: number;
}

/**
 * Row assignment result mapping node ids to git-log rows.
 * 노드 id를 git-log 행에 매핑하는 결과입니다.
 */
export interface ChatGraphRowLayout {
  rowByNodeId: Map<string, number>;
  rows: number;
}

/**
 * Mutable message node used while assembling the message tree.
 * 메시지 트리를 조립하는 동안 사용되는 가변 메시지 노드입니다.
 */
export interface MutableMessageNode {
  id: string;
  message: Message;
  parentId?: string;
  children: string[];
  terminals: ChatGraphTerminal[];
  messageIndex: number;
  synthetic: boolean;
}

/**
 * Display-layer node pairing a rendered node with its display children.
 * 렌더링된 노드와 디스플레이 자식을 짝짓는 디스플레이 계층 노드입니다.
 */
export interface DisplayNode {
  node: RenderedChatNode;
  children: string[];
}