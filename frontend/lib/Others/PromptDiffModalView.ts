import { modifySideRole, nonModifyLineRole } from "./PromptDiffModalStyles";
import type {
  DiffPart,
  DiffSegment,
  ModifyPart,
  RenderLine,
  SegmentOptions,
  Side,
  SplitLineRole,
  SplitRow,
} from "./PromptDiffModalTypes";

type GroupSegment = Extract<DiffSegment, { parts: DiffPart[] }>;

interface KeepRun {
  from: number;
  to: number;
}

/**
 * Marks context parts around changes as kept.
 * 변경 주변의 컨텍스트 파트를 유지 대상으로 표시합니다.
 *
 * @param parts - Diff parts to inspect. 검사할 차이 파트입니다.
 * @param keep - Keep mask to update. 갱신할 유지 마스크입니다.
 * @param radius - Context radius. 컨텍스트 반경입니다.
 */
function markContextKeep(parts: DiffPart[], keep: boolean[], radius: number): void {
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].k === 'same') continue;
    const from = Math.max(0, i - radius);
    const to = Math.min(parts.length - 1, i + radius);
    for (let j = from; j <= to; j++) {
      keep[j] = true;
    }
  }
}

/**
 * Applies expanded hidden ranges to the keep mask.
 * 펼쳐진 숨김 범위를 유지 마스크에 적용합니다.
 *
 * @param keep - Keep mask to update. 갱신할 유지 마스크입니다.
 * @param opts - Segment options with ranges and scope. 범위와 스코프가 있는 세그먼트 옵션입니다.
 */
function applyExpandedRanges(keep: boolean[], opts: SegmentOptions): void {
  const len = keep.length;
  for (const r of opts.expandedRanges) {
    if (r.scope !== opts.scope) continue;
    const from = Math.max(0, r.from);
    const to = Math.min(len - 1, r.to);
    for (let j = from; j <= to; j++) {
      keep[j] = true;
    }
  }
}

/**
 * Builds the visibility mask for diff parts.
 * 차이 파트의 가시성 마스크를 생성합니다.
 *
 * @param parts - Diff parts. 차이 파트입니다.
 * @param opts - Segment options. 세그먼트 옵션입니다.
 * @returns Keep mask or null when nothing remains visible. 표시할 항목이 없으면 null입니다.
 */
function buildKeepMask(parts: DiffPart[], opts: SegmentOptions): boolean[] | null {
  const len = parts.length;
  const keep = new Array<boolean>(len).fill(!opts.showOnlyChanges);
  if (!opts.showOnlyChanges) {
    return keep;
  }
  markContextKeep(parts, keep, opts.contextRadius);
  if (!keep.some(Boolean)) {
    return null;
  }
  applyExpandedRanges(keep, opts);
  return keep;
}

/**
 * Finds contiguous runs of kept indices.
 * 유지된 인덱스의 연속 구간을 찾습니다.
 *
 * @param keep - Visibility mask. 가시성 마스크입니다.
 * @returns Contiguous kept runs. 연속 유지 구간입니다.
 */
function findKeptRuns(keep: boolean[]): KeepRun[] {
  const runs: KeepRun[] = [];
  let start = -1;
  for (let i = 0; i < keep.length; i++) {
    if (keep[i]) {
      if (start === -1) start = i;
      continue;
    }
    if (start !== -1) {
      runs.push({ from: start, to: i - 1 });
      start = -1;
    }
  }
  if (start !== -1) {
    runs.push({ from: start, to: keep.length - 1 });
  }
  return runs;
}

/**
 * Appends a divider segment when visible.
 * 표시 가능한 구분선 세그먼트를 추가합니다.
 *
 * @param segs - Target segment list. 대상 세그먼트 목록입니다.
 * @param scope - Segment scope id. 세그먼트 스코프 ID입니다.
 * @param divider - Divider position and range. 구분선 위치와 범위입니다.
 */
function appendDivider(
  segs: DiffSegment[],
  scope: string,
  divider: { pos: 'start' | 'between' | 'end'; from: number; to: number },
): void {
  const { pos, from, to } = divider;
  if (from > to) {
    if (pos === 'start' || pos === 'end') {
      segs.push({ kind: 'divider', pos, id: `${scope}-${pos}`, from, to, omitted: 0 });
    }
    return;
  }
  segs.push({
    kind: 'divider',
    pos,
    id: `${scope}:${from}-${to}`,
    from,
    to,
    omitted: to - from + 1,
  });
}

/**
 * Groups one kept run into context/change segments.
 * 유지 구간 하나를 컨텍스트/변경 세그먼트로 묶습니다.
 *
 * @param parts - Diff parts. 차이 파트입니다.
 * @param from - Start index. 시작 인덱스입니다.
 * @param to - End index. 종료 인덱스입니다.
 * @returns Grouped segments. 묶인 세그먼트입니다.
 */
function segmentRun(parts: DiffPart[], from: number, to: number): GroupSegment[] {
  const segs: GroupSegment[] = [];
  let current: GroupSegment | null = null;
  for (let i = from; i <= to; i++) {
    const part = parts[i];
    const ctx = part.k === 'same';
    const kind: 'context' | 'changes' = ctx ? 'context' : 'changes';
    if (current && current.kind !== kind) {
      segs.push(current);
      current = null;
    }
    if (!current) {
      current = { kind, parts: [] };
    }
    current.parts.push(part);
  }
  if (current) {
    segs.push(current);
  }
  return segs;
}

/**
 * Builds visible diff segments with optional skipped-line dividers.
 * 선택적 생략 라인 구분선과 함께 표시할 차이 세그먼트를 생성합니다.
 *
 * @param parts - Diff parts to segment. 세그먼트로 나눌 차이 파트입니다.
 * @param opts - Segment options. 세그먼트 옵션입니다.
 * @returns Visibility segments. 가시성 세그먼트입니다.
 */
export function buildSegments(parts: DiffPart[], opts: SegmentOptions): DiffSegment[] {
  const len = parts.length;
  if (len === 0) return [];
  const keep = buildKeepMask(parts, opts);
  if (!keep) return [];
  const runs = findKeptRuns(keep);
  if (runs.length === 0) return [];
  const segs: DiffSegment[] = [];
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    if (opts.showOnlyChanges) {
      if (r === 0) {
        appendDivider(segs, opts.scope, { pos: 'start', from: 0, to: run.from - 1 });
      } else {
        const previous = runs[r - 1];
        appendDivider(segs, opts.scope, {
          pos: 'between',
          from: previous.to + 1,
          to: run.from - 1,
        });
      }
    }
    segs.push(...segmentRun(parts, run.from, run.to));
  }
  if (opts.showOnlyChanges) {
    const last = runs[runs.length - 1];
    appendDivider(segs, opts.scope, { pos: 'end', from: last.to + 1, to: len - 1 });
  }
  return segs;
}

/**
 * Groups consecutive modify parts when grouping is enabled.
 * 그룹화가 활성화되면 연속된 수정 파트를 묶습니다.
 *
 * @param parts - Diff parts to render. 렌더링할 차이 파트입니다.
 * @param isGrouped - Whether modify grouping is active. 수정 그룹화 활성 여부입니다.
 * @returns Render lines. 렌더링 라인입니다.
 */
export function buildLines(parts: DiffPart[], isGrouped: boolean): RenderLine[] {
  if (!isGrouped) return parts.map((part) => ({ kind: 'simple', part }));
  const lines: RenderLine[] = [];
  let buffer: ModifyPart[] = [];
  const flushBuffer = () => {
    if (!buffer.length) return;
    if (buffer.length === 1) {
      lines.push({ kind: 'simple', part: buffer[0] });
    } else {
      lines.push({ kind: 'modifyGroup', parts: buffer });
    }
    buffer = [];
  };
  for (const part of parts) {
    if (part.k === 'modify') {
      buffer.push(part);
    } else {
      flushBuffer();
      lines.push({ kind: 'simple', part });
    }
  }
  flushBuffer();
  return lines;
}

/**
 * Returns the split-view role of a diff part on one side.
 * 한쪽에서 차이 파트의 분할 보기 역할을 반환합니다.
 *
 * @param part - Diff part. 차이 파트입니다.
 * @param side - Side to inspect. 검사할 방향입니다.
 * @returns Role or null. 역할 또는 null입니다.
 */
function roleOfPart(part: DiffPart, side: Side): SplitLineRole {
  if (part.k === 'modify') return modifySideRole(part, side);
  return nonModifyLineRole(part);
}

/**
 * Converts segments into split-view rows.
 * 세그먼트를 분할 보기 행으로 변환합니다.
 *
 * @param segments - Visibility segments. 가시성 세그먼트입니다.
 * @param scope - Row key scope. 행 키 스코프입니다.
 * @returns Split rows. 분할 행입니다.
 */
export function toSplitRows(segments: DiffSegment[], scope: string): SplitRow[] {
  const rows: SplitRow[] = [];
  let idx = 0;
  for (const seg of segments) {
    if (seg.kind === 'divider') {
      rows.push({ kind: 'divider', seg, scope, key: seg.id });
      continue;
    }
    for (const part of seg.parts) {
      const leftRole = roleOfPart(part, 'left');
      const rightRole = roleOfPart(part, 'right');
      const key = `${scope}:r${idx++}`;
      if (part.k === 'remove') {
        rows.push({
          kind: 'row',
          key,
          left: { kind: 'part', side: 'left', part, role: leftRole },
          right: { kind: 'empty', role: rightRole },
        });
      } else if (part.k === 'add') {
        rows.push({
          kind: 'row',
          key,
          left: { kind: 'empty', role: leftRole },
          right: { kind: 'part', side: 'right', part, role: rightRole },
        });
      } else {
        rows.push({
          kind: 'row',
          key,
          left: { kind: 'part', side: 'left', part, role: leftRole },
          right: { kind: 'part', side: 'right', part, role: rightRole },
        });
      }
    }
  }
  return rows;
}
