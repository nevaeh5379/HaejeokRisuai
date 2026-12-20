type HighlightType =
  | "decorator"
  | "deprecated"
  | "cbsnest0"
  | "cbsnest1"
  | "cbsnest2"
  | "cbsnest3"
  | "cbsnest4"
  | "cbsdisplay"
  | "comment";

type HighLightRange = [number, number];
type HighlightInt = [HighLightRange, HighlightType];
type HighlightIntRanged = [Range, HighlightType];

const highLights = new Map<number, HighlightIntRanged[]>();

/**
 * Collected text nodes with cumulative pointers and concatenated lowercase text.
 * 누적 포인터와 연결된 소문자 텍스트와 함께 수집된 텍스트 노드들입니다.
 */
interface HighlightTextIndex {
  nodes: Node[];
  nodePointers: number[];
  fullText: string;
}

/**
 * Collects every text node under the element into a flat searchable string.
 * 요소 하위의 모든 텍스트 노드를 평탄한 검색 문자열로 수집합니다.
 *
 * @param highlightDom - Host element to walk. 순회할 호스트 요소입니다.
 * @returns Text nodes, cumulative pointers, and lowercase text. 텍스트 노드, 누적 포인터, 소문자 텍스트입니다.
 */
function collectHighlightText(highlightDom: HTMLElement): HighlightTextIndex {
  const walker = document.createTreeWalker(
    highlightDom,
    NodeFilter.SHOW_TEXT,
  );
  const nodes: Node[] = [];
  const nodePointers: number[] = [];
  let currentNode = walker.nextNode();
  let fullText = "";
  let pointer = 0;
  while (currentNode) {
    const textContent = currentNode.textContent ?? "";
    pointer += textContent.length;
    nodes.push(currentNode);
    nodePointers.push(pointer);
    fullText += textContent;
    currentNode = walker.nextNode();
  }

  //this is because we need to match the text content case-insensitively
  fullText = fullText.toLocaleLowerCase();
  return { nodes, nodePointers, fullText };
}

/**
 * Builds a converter mapping character offsets to DOM ranges across text nodes.
 * 문자열 오프셋을 텍스트 노드 간 DOM 범위로 변환하는 컨버터를 생성합니다.
 *
 * @param nodes - Collected text nodes. 수집된 텍스트 노드들입니다.
 * @param nodePointers - Cumulative end pointer per node. 노드별 누적 종료 포인터입니다.
 * @returns Converter from `[start, end]` offsets to DOM ranges. `[start, end]` 오프셋을 DOM 범위로 변환하는 함수입니다.
 */
function createRangeConverter(
  nodes: Node[],
  nodePointers: number[],
): (start: number, end: number) => Range[] {
  const offsetBefore = (index: number) =>
    index > 0 ? nodePointers[index - 1] : 0;
  return (start: number, end: number) => {
    const startNodeIndex = nodePointers.findIndex(
      (pointer) => pointer >= start,
    );
    const endNodeIndex = nodePointers.findIndex(
      (pointer) => pointer >= end,
    );

    if (startNodeIndex === -1 || endNodeIndex === -1) return [];

    const startNode = nodes[startNodeIndex];
    const endNode = nodes[endNodeIndex];

    if (startNode === endNode) {
      const range = new Range();
      range.setStart(startNode, start - offsetBefore(startNodeIndex));
      range.setEnd(endNode, end - offsetBefore(endNodeIndex));
      return [range];
    }

    const startNodeRange = new Range();
    const endNodeRange = new Range();
    startNodeRange.setStart(startNode, start - offsetBefore(startNodeIndex));
    startNodeRange.setEnd(startNode, startNode.textContent?.length ?? 0);
    endNodeRange.setStart(endNode, 0);
    endNodeRange.setEnd(endNode, end - offsetBefore(endNodeIndex));
    return [startNodeRange, endNodeRange];
  };
}

/**
 * Converts parser output ranges into DOM ranges.
 * 파서 출력 범위를 DOM 범위로 변환합니다.
 *
 * @param parsed - Parser output `[range, type]` entries. 파서 출력 `[range, type]` 항목들입니다.
 * @param convert - Offset-to-DOM-range converter. 오프셋-to-DOM-범위 컨버터입니다.
 * @returns DOM ranged highlights. DOM 범위가 지정된 하이라이트들입니다.
 */
function collectParsedRanges(
  parsed: HighlightInt[],
  convert: (start: number, end: number) => Range[],
): HighlightIntRanged[] {
  const ranges: HighlightIntRanged[] = [];
  for (const rinit of parsed) {
    const r = rinit[0];
    for (const range of convert(r[0], r[1])) ranges.push([range, rinit[1]]);
  }
  return ranges;
}

/**
 * Converts regex syntax matches into DOM ranges.
 * 정규식 문법 매치를 DOM 범위로 변환합니다.
 *
 * @param fullText - Concatenated lowercase text. 연결된 소문자 텍스트입니다.
 * @param convert - Offset-to-DOM-range converter. 오프셋-to-DOM-범위 컨버터입니다.
 * @returns DOM ranged highlights. DOM 범위가 지정된 하이라이트들입니다.
 */
function collectSyntaxRanges(
  fullText: string,
  convert: (start: number, end: number) => Range[],
): HighlightIntRanged[] {
  const ranges: HighlightIntRanged[] = [];
  for (const syntax of highlighterSyntax) {
    const regex = syntax.regex;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(fullText)) !== null) {
      const converted = convert(match.index, match.index + match[0].length);
      for (const range of converted) ranges.push([range, syntax.type]);
    }
  }
  return ranges;
}

export const highlighter = (highlightDom: HTMLElement, id: number) => {
  try {
    const { nodes, nodePointers, fullText } =
      collectHighlightText(highlightDom);
    const convert = createRangeConverter(nodes, nodePointers);
    const parsed = simpleCBSHighlightParser(fullText);
    const ranges = [
      ...collectParsedRanges(parsed, convert),
      ...collectSyntaxRanges(fullText, convert),
    ];

    highLights.set(id, ranges);

    runHighlight();
  } catch {
    // Highlighting is best-effort; ignore measurement failures.
  }
};

const runHighlight = () => {
  const formatedRanges = new Map<string, Range[]>();
  for (const h of highLights) {
    for (const range of h[1]) {
      const type = range[1];
      const list = formatedRanges.get(type);
      if (list) list.push(range[0]);
      else formatedRanges.set(type, [range[0]]);
    }
  }

  for (const [key, list] of formatedRanges) {
    CSS.highlights.set(key, new Highlight(...list));
  }
};

let highlightIds = 0;

export const getNewHighlightId = () => {
  return highlightIds++;
};

export const removeHighlight = (id: number) => {
  highLights.delete(id);
};

const normalCBS = [
  "char",
  "user",
  "char_persona",
  "description",
  "char_desc",
  "example_dialogue",
  "previous_char_chat",
  "lastcharmessage",
  "previous_user_chat",
  "lastusermessage",
  "example_message",
  "persona",
  "user_persona",
  "lorebook",
  "world_info",
  "history",
  "messages",
  "chat_index",
  "first_msg_index",
  "blank",
  "none",
  "message_time",
  "message_date",
  "time",
  "date",
  "isotime",
  "isodate",
  "message_idle_duration",
  "idle_duration",
  "br",
  "newline",
  "model",
  "axmodel",
  "role",
  "jbtoggled",
  "random",
  "maxcontext",
  "lastmessage",
  "lastmessageid",
  "lastmessageindex",
  "emotionlist",
  "assetlist",
  "prefill_supported",
  "unixtime",
  "slot",
  "module_enabled",
  "is_first_message",
  "/",
  "/if",
  "/each",
  "/pure",
  "/if_pure",
  "/func",
  "/pure_display",
];

const normalCBSwithParams = [
  "getvar",
  "calc",
  "addvar",
  "setvar",
  "setdefaultvar",
  "button",
  "equal",
  "not_equal",
  "file",
  "startswith",
  "endswith",
  "contains",
  "replace",
  "split",
  "join",
  "spread",
  "trim",
  "length",
  "arraylength",
  "array_length",
  "lower",
  "upper",
  "capitalize",
  "round",
  "floor",
  "ceil",
  "abs",
  "previous_chat_log",
  "tonumber",
  "arrayelement",
  "array_element",
  "arrayshift",
  "array_shift",
  "arraypop",
  "array_pop",
  "arraypush",
  "array_push",
  "arraysplice",
  "array_splice",
  "makearray",
  "array",
  "a",
  "make_array",
  "history",
  "messages",
  "range",
  "date",
  "time",
  "datetimeformat",
  "date_time_format",
  "random",
  "pick",
  "roll",
  "datetimeformat",
  "hidden_key",
  "reverse",
  "getglobalvar",
  "position",
  "slot",
  "rollp",
  "and",
  "or",
  "not",
  "message_time_array",
  "filter",
  "greater",
  "less",
  "greater_equal",
  "less_equal",
  "arg",
];

const displayRelatedCBS = [
  "raw",
  "img",
  "video",
  "audio",
  "bg",
  "emotion",
  "asset",
  "video-img",
  "comment",
  "image",
];

const nestedCBS = [
  "#if",
  "#if_pure ",
  "#pure ",
  "#each ",
  "#func",
  "#pure_display",
];

const specialCBS = [
  "random:",
  "pick:",
  "roll:",
  "datetimeformat:",
  "? ",
  "hidden_key: ",
  "reverse: ",
  ...nestedCBS,
];

const deprecatedCBS = [
  "personality",
  "scenario",
  "main_prompt",
  "system_prompt",
  "ujb",
  "global_note",
  "system_note",
];

const deprecatedCBSwithParams = ["remaind", "pow"];

export const decorators = [
  "activate_only_after",
  "activate_only_every",
  "keep_activate_after_match",
  "dont_activate_after_match",
  "depth",
  "reverse_depth",
  "instruct_depth",
  "reverse_instruct_depth",
  "instruct_scan_depth",
  "role",
  "scan_depth",
  "is_greeting",
  "position",
  "ignore_on_max_context",
  "additional_keys",
  "exclude_keys",
  "is_user_icon",
  "activate",
  "dont_activate",
  "disable_ui_prompt",
  "probability",
  "exclude_keys_all",
  "match_full_word",
  "match_partial_word",
];

const deprecatedDecorators = ["end", "assistant", "user", "system"];

export const AllCBS = [
  ...normalCBS,
  ...normalCBSwithParams.concat(displayRelatedCBS).map((v) => {
    return v + ":";
  }),
  ...nestedCBS,
];

const highlighterSyntax = [
  {
    regex: /<(char|user|bot)>/gi,
    type: "deprecated",
  },
  {
    regex: new RegExp(`@@@?(${decorators.join("|")})`, "gi"),
    type: "decorator",
  },
  {
    regex: new RegExp(`@@@?(${deprecatedDecorators.join("|")})`, "gi"),
    type: "deprecated",
  },
] as const;

const CBS_NEST_TYPES = [
  "cbsnest0",
  "cbsnest1",
  "cbsnest2",
  "cbsnest3",
  "cbsnest4",
] as const;

/**
 * One classification rule for a CBS token captured inside `{{ }}`.
 * `{{ }}` 내부에서 잡힌 CBS 토큰을 분류하는 규칙 하나입니다.
 */
interface CBSMatchRule {
  /** Candidate token names. 후보 토큰 이름들입니다. */
  candidates: string[];
  /** Required suffix appended to each candidate. 각 후보에 붙는 필수 접미사입니다. */
  suffix: string;
  /** Highlight mode assigned on match. 일치 시 지정되는 하이라이트 모드입니다. */
  mode: number;
  /** Whether candidates must match exactly. 후보가 완전 일치해야 하는지 여부입니다. */
  exact: boolean;
}

const CBS_MATCH_RULES: CBSMatchRule[] = [
  { candidates: normalCBS, suffix: "", mode: 1, exact: true },
  { candidates: deprecatedCBS, suffix: "", mode: 3, exact: true },
  { candidates: normalCBSwithParams, suffix: "::", mode: 1, exact: false },
  { candidates: deprecatedCBSwithParams, suffix: "::", mode: 3, exact: false },
  { candidates: displayRelatedCBS, suffix: "::", mode: 2, exact: false },
  { candidates: specialCBS, suffix: "", mode: 1, exact: false },
];

/**
 * Classifies a CBS token string into a highlight mode using the rule table.
 * 규칙 표를 사용해 CBS 토큰 문자열을 하이라이트 모드로 분류합니다.
 *
 * @param upString - Uppercased token text between braces. 중괄호 사이의 대문자 토큰 텍스트입니다.
 * @returns Matched mode, `10` when unmatched, or `4` for comments. 일치한 모드이며, 미일치 시 `10`, 주석이면 `4`입니다.
 */
function classifyCBSUpString(upString: string): number {
  for (const rule of CBS_MATCH_RULES) {
    for (const arg of rule.candidates) {
      const candidate = arg + rule.suffix;
      const matched = rule.exact
        ? upString === arg
        : upString.startsWith(candidate);
      if (matched) return rule.mode;
    }
  }
  if (upString.startsWith("// ")) return 4;
  return 10;
}

function simpleCBSHighlightParser(text: string) {
  const lowerText = text.toLowerCase();
  let depth = 0;
  let pointer = 0;
  const depthStarts = new Uint8Array(100);
  const highlightMode = new Uint8Array(100);

  const ranges: HighlightInt[] = [];

  const checkHighlight = () => {
    if (depth === 0 || highlightMode[depth] !== 0) return;
    highlightMode[depth] = 10;
    const upString = lowerText.slice(depthStarts[depth], pointer);
    highlightMode[depth] = classifyCBSUpString(upString);
    colorHighlight();
  };

  const colorHighlight = () => {
    if (highlightMode[depth] === 10) return;
    const range: HighLightRange = [depthStarts[depth] - 2, pointer + 2];
    switch (highlightMode[depth]) {
      case 1:
        ranges.push([range, CBS_NEST_TYPES[depth % 5]]);
        break;
      case 2:
        ranges.push([range, "cbsdisplay"]);
        break;
      case 3:
        ranges.push([range, "deprecated"]);
        break;
      case 4:
        ranges.push([range, "comment"]);
        break;
    }
  };

  while (pointer < lowerText.length) {
    const c = lowerText[pointer];
    const nextC = lowerText[pointer + 1];
    if (c === "{" && nextC === "{") {
      checkHighlight();
      depth++;
      pointer++;
      depthStarts[depth] = pointer + 1;
      highlightMode[depth] = 0;
    } else if (c === "}" && nextC === "}") {
      if (highlightMode[depth] === 0) checkHighlight();
      else colorHighlight();

      depth--;
      pointer++;
      depthStarts[depth] = pointer;
    }
    pointer++;
  }

  return ranges;
}
