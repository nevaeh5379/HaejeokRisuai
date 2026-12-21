/** Diff count totals. 차이 집계 합계입니다. */
export type DiffCounts = { modifiedCount: number; addedCount: number; removedCount: number };

/** Prompt card kind. 프롬프트 카드 종류입니다. */
export type PromptKind = 'plain' | 'chatml' | 'typed' | 'authorNote' | 'chat';

/** Simple line diff kind. 단순 라인 차이 종류입니다. */
export type SimpleDiff = 'same' | 'add' | 'remove';

/** Prompt card representation. 프롬프트 카드 표현입니다. */
export type PromptCard = {
  kind: PromptKind;
  role?: 'system' | 'bot' | 'user' | 'unknown';
  header: string;
  name: string;
  body: string | null;
};

/** Prompt line representation. 프롬프트 라인 표현입니다. */
export type PromptLine = {
  kind: PromptKind;
  header: string;
  name: string;
  id: number;
  lineRole: 'name' | 'header' | 'body';
  text: string;
};

/** Diff word token. 차이 단어 토큰입니다. */
export type WordToken = { t: SimpleDiff; v: string };

/** Card-level diff summary part. 카드 단위 차이 요약 파트입니다. */
export type CardDiffSummaryPart =
  | { k: 'same'; card: PromptCard }
  | { k: 'add'; card: PromptCard }
  | { k: 'remove'; card: PromptCard }
  | { k: 'modify'; left: PromptCard; right: PromptCard };

/** Card-level diff summary. 카드 단위 차이 요약입니다. */
export type CardDiffSummary = {
  parts: CardDiffSummaryPart[];
  counts: DiffCounts;
};

/** Card body diff result entry. 카드 본문 차이 결과 항목입니다. */
export type CardBodyDiff =
  | { k: 'add' | 'remove'; bodyLines: DiffResult }
  | { k: 'same'; bodyLines: DiffResult }
  | { k: 'modify'; left: PromptCard; right: PromptCard; bodyLines: DiffResult };

/** Card diff result with aggregate counts. 집계가 포함된 카드 차이 결과입니다. */
export type CardDiffResult = { parts: CardBodyDiff[]; counts: DiffCounts; cardCounts: DiffCounts };

/** Diff part entry. 차이 파트 항목입니다. */
export type DiffPart =
  | { k: SimpleDiff; src: 'flattext'; v: string }
  | { k: SimpleDiff; src: 'linebyline'; line: PromptLine }
  | { k: 'modify'; src: 'flattext'; left: string; right: string; tokens: WordToken[] }
  | { k: 'modify'; src: 'linebyline'; left: PromptLine; right: PromptLine; tokens: WordToken[] };

/** Flat diff result. 평면 차이 결과입니다. */
export type DiffResult = { parts: DiffPart[]; counts: DiffCounts };

/** A modified diff part. 수정된 차이 파트입니다. */
export type ModifyPart = Extract<DiffPart, { k: 'modify' }>;

/** Split view line role. 분할 보기 라인 역할입니다. */
export type SplitLineRole = 'name' | 'header' | 'body' | null;

/** Split view side. 분할 보기 방향입니다. */
export type Side = 'left' | 'right';

/** Split view cell. 분할 보기 셀입니다. */
export type SplitCell =
  | { kind: 'empty'; role: SplitLineRole }
  | { kind: 'part'; side: Side; part: DiffPart; role: SplitLineRole };

/** Split view row. 분할 보기 행입니다. */
export type SplitRow =
  | { kind: 'divider'; seg: Extract<DiffSegment, { kind: 'divider' }>; scope: string; key: string }
  | { kind: 'row'; left: SplitCell; right: SplitCell; key: string };

/** Renderable line entry. 렌더링 가능한 라인 항목입니다. */
export type RenderLine =
  | { kind: 'simple'; part: DiffPart }
  | { kind: 'modifyGroup'; parts: ModifyPart[] };

/** Diff view segment. 차이 보기 세그먼트입니다. */
export type DiffSegment =
  | { kind: 'context' | 'changes'; parts: DiffPart[] }
  | { kind: 'divider'; pos: 'start' | 'between' | 'end'; omitted: number; id: string; from: number; to: number };

/** Matched line pair indices. 매칭된 라인 쌍 인덱스입니다. */
export type Pair = {
  leftIndex: number;
  rightIndex: number;
};

/** Alignment cell indices. 정렬 셀 인덱스입니다. */
export type PairCell = {
  leftIndex: number | null;
  rightIndex: number | null;
};

/** Bigram frequency profile. 바이그램 빈도 프로필입니다. */
export type BigramProfile = {
  counts: Map<number, number>;
  total: number;
};

/** Prepared line for similarity scoring. 유사도 점수용 준비된 라인입니다. */
export type PreparedLine = {
  raw: string;
  norm: string;
  rawLen: number;
  normLen: number;
  trimmedLen: number;
  profile: BigramProfile;
};

/** Expanded hidden range. 펼쳐진 숨김 범위입니다. */
export type ExpandedRange = { scope: string; from: number; to: number };

/** Segment building options. 세그먼트 생성 옵션입니다. */
export type SegmentOptions = {
  showOnlyChanges: boolean;
  contextRadius: number;
  scope: string;
  expandedRanges: ExpandedRange[];
};

/** Non-modify diff part. 수정이 아닌 차이 파트입니다. */
export type NonModifyPart = Exclude<DiffPart, { k: 'modify' }>;

/** Token style class pack. 토큰 스타일 클래스 묶음입니다. */
export type TokenClassPack = { add: string; remove: string; same: string };

/** Diff display style. 차이 표시 스타일입니다. */
export type DiffStyle = 'line' | 'intraline';

/** Format display style. 형식 표시 스타일입니다. */
export type FormatStyle = 'raw' | 'card';

/** View display style. 보기 표시 스타일입니다. */
export type ViewStyle = 'unified' | 'split';
