import type {
  DiffPart,
  DiffStyle,
  ModifyPart,
  NonModifyPart,
  Side,
  SimpleDiff,
  SplitLineRole,
  TokenClassPack,
} from "./PromptDiffModalTypes";

/** Pill button base classes. 필 버튼 기본 클래스입니다. */
export const pillBase = 'px-2 py-1 text-xs cursor-pointer select-none';
/** Active pill classes. 활성 필 클래스입니다. */
export const pillActive = 'text-black bg-white';
/** Inactive pill classes. 비활성 필 클래스입니다. */
export const pillInactive = 'text-textcolor2 bg-transparent';
const diffLineBase = 'whitespace-pre-wrap';
const diffLineCommon = 'border-l-4 rounded-sm pl-2';

const diffSameClass = 'text-textcolor';
const diffAddClass = `${diffLineCommon} bg-green-500/10 border-green-500 text-green-400`;
const diffRemoveClass = `${diffLineCommon} bg-red-500/10 border-red-500 text-red-400`;

const tokenAddClass = 'text-green-400 bg-green-500/15 rounded-sm px-0.5';
const tokenRemoveClass = 'text-red-400 bg-red-500/15 rounded-sm px-0.5';
const tokenSameClass = 'text-textcolor';

/** Removed line classes. 제거된 라인 클래스입니다. */
export const lineRemoveClass = 'pl-2 border-l-4 border-red-500 bg-red-500/10 text-red-400 rounded-sm';
/** Added line classes. 추가된 라인 클래스입니다. */
export const lineAddClass = 'pl-2 border-l-4 border-green-500 bg-green-500/10 text-green-400 rounded-sm';
/**
 * Modified line classes.
 * 수정된 라인 클래스입니다.
 */
export const lineModifyClass = 'pl-2 border-l-4 border-blue-500 bg-blue-500/10 rounded-sm';

/** Name/header tag classes. 이름/헤더 태그 클래스입니다. */
export const nameHeaderTagClass = 'shrink-0 text-[10px] px-1.5 py-0.5 rounded-sm border border-white/15 text-textcolor2 bg-black/20';

/** Empty split cell classes. 빈 분할 셀 클래스입니다. */
export const splitEmptyLineClass = `${diffLineBase} ${diffLineCommon} ` +
  'border-white/10 text-transparent select-none ' +
  'bg-[linear-gradient(135deg,rgba(255,255,255,0.06)_0,rgba(255,255,255,0.06)_10px,rgba(255,255,255,0.02)_10px,rgba(255,255,255,0.02)_20px)] ' +
  'bg-[length:20px_20px]';

/** Word token classes for line-view add side. 라인 보기 추가 측 단어 토큰 클래스입니다. */
export const tokenPackLineAdd: TokenClassPack = {
  add: 'bg-green-500/20 rounded-sm px-0.5',
  remove: '',
  same: 'text-green-200/90',
};

/** Word token classes for line-view remove side. 라인 보기 제거 측 단어 토큰 클래스입니다. */
export const tokenPackLineRemove: TokenClassPack = {
  add: '',
  remove: 'bg-red-500/20 rounded-sm px-0.5',
  same: 'text-red-200/90',
};

/** Word token classes for intraline view. 인트라라인 보기 단어 토큰 클래스입니다. */
export const tokenPackIntraline: TokenClassPack = {
  add: tokenAddClass,
  remove: tokenRemoveClass,
  same: tokenSameClass,
};

/**
 * Returns line classes for a non-modify diff part.
 * 수정이 아닌 차이 파트의 라인 클래스를 반환합니다.
 *
 * @param part - Non-modify diff part. 수정이 아닌 차이 파트입니다.
 * @returns CSS class string. CSS 클래스 문자열입니다.
 */
export function lineClassOf(part: NonModifyPart): string {
  if (part.k === 'same') return `${diffLineBase} ${diffSameClass}`;
  if (part.k === 'add') return `${diffLineBase} ${diffAddClass}`;
  return `${diffLineBase} ${diffRemoveClass}`;
}

/**
 * Returns the display text for a non-modify diff part.
 * 수정이 아닌 차이 파트의 표시 텍스트를 반환합니다.
 *
 * @param part - Non-modify diff part. 수정이 아닌 차이 파트입니다.
 * @returns Display text. 표시 텍스트입니다.
 */
export function lineTextOf(part: NonModifyPart): string {
  return part.src === 'flattext' ? part.v : part.line.text;
}

/**
 * Returns the line role for a non-modify diff part.
 * 수정이 아닌 차이 파트의 라인 역할을 반환합니다.
 *
 * @param part - Non-modify diff part. 수정이 아닌 차이 파트입니다.
 * @returns Role or null for flat text. 평면 텍스트의 경우 null입니다.
 */
export function nonModifyLineRole(part: NonModifyPart): SplitLineRole {
  return part.src === 'linebyline' ? part.line.lineRole : null;
}

/**
 * Reports whether a part is a name line.
 * 파트가 이름 라인인지 여부를 반환합니다.
 *
 * @param part - Diff part to inspect. 검사할 차이 파트입니다.
 * @returns Whether it is a name line. 이름 라인 여부입니다.
 */
export function isNameLine(part: DiffPart): boolean {
  return part.src === 'linebyline' && part.k !== 'modify' && part.line.lineRole === 'name';
}

/**
 * Reports whether a part is a header line.
 * 파트가 헤더 라인인지 여부를 반환합니다.
 *
 * @param part - Diff part to inspect. 검사할 차이 파트입니다.
 * @returns Whether it is a header line. 헤더 라인 여부입니다.
 */
export function isHeaderLine(part: DiffPart): boolean {
  return part.src === 'linebyline' && part.k !== 'modify' && part.line.lineRole === 'header';
}

/**
 * Returns the line role on one side of a modify part.
 * 수정 파트의 한쪽 라인 역할을 반환합니다.
 *
 * @param part - Modify part. 수정 파트입니다.
 * @param side - Side to inspect. 검사할 방향입니다.
 * @returns Line role or null for flat text. 평면 텍스트의 경우 null입니다.
 */
export function modifySideRole(part: ModifyPart, side: Side): SplitLineRole {
  if (part.src !== 'linebyline') return null;
  return side === 'left' ? part.left.lineRole : part.right.lineRole;
}

/**
 * Returns the line text on one side of a modify part.
 * 수정 파트의 한쪽 라인 텍스트를 반환합니다.
 *
 * @param part - Modify part. 수정 파트입니다.
 * @param isLeft - Whether to read the left side. 왼쪽을 읽을지 여부입니다.
 * @returns Text or null for flat text. 평면 텍스트의 경우 null입니다.
 */
export function modifySideText(part: ModifyPart, isLeft: boolean): string | null {
  if (part.src !== 'linebyline') return null;
  return isLeft ? part.left.text : part.right.text;
}

/**
 * Returns the line role on the right side of a modify part.
 * 수정 파트 오른쪽의 라인 역할을 반환합니다.
 *
 * @param part - Modify part. 수정 파트입니다.
 * @returns Right role or null for flat text. 평면 텍스트의 경우 null입니다.
 */
export function modifyRightRole(part: ModifyPart): SplitLineRole {
  return modifySideRole(part, 'right');
}

/**
 * Returns the right-side text of a modify part.
 * 수정 파트의 오른쪽 텍스트를 반환합니다.
 *
 * @param part - Modify part. 수정 파트입니다.
 * @returns Right text or null for flat text. 평면 텍스트의 경우 null입니다.
 */
export function modifyRightText(part: ModifyPart): string | null {
  return modifySideText(part, false);
}

/**
 * Returns the name/type tag text for a modify part.
 * 수정 파트의 이름/타입 태그 텍스트를 반환합니다.
 *
 * @param part - Modify part. 수정 파트입니다.
 * @returns Tag text or null. 태그 텍스트 또는 null입니다.
 */
export function tagText(part: ModifyPart): string | null {
  if (part.src !== 'linebyline') return null;
  if (part.right.lineRole === 'name') return 'NAME';
  if (part.right.lineRole === 'header') return 'TYPE';
  return null;
}

/**
 * Returns the token class for a token kind.
 * 토큰 종류의 토큰 클래스를 반환합니다.
 *
 * @param tokenKind - Token diff kind. 토큰 차이 종류입니다.
 * @param pack - Class pack to read from. 읽어올 클래스 묶음입니다.
 * @returns CSS class string. CSS 클래스 문자열입니다.
 */
export function tokenClassOf(tokenKind: SimpleDiff, pack: TokenClassPack): string {
  if (tokenKind === 'add') return pack.add;
  if (tokenKind === 'remove') return pack.remove;
  return pack.same;
}

/**
 * Returns the class for split token packs.
 * 분할 토큰 묶음의 클래스를 반환합니다.
 *
 * @param isLeft - Whether the cell is on the left. 셀이 왼쪽인지 여부입니다.
 * @param diffStyle - Active diff style. 현재 차이 스타일입니다.
 * @returns Token class pack. 토큰 클래스 묶음입니다.
 */
export function splitTokenPack(isLeft: boolean, diffStyle: DiffStyle): TokenClassPack {
  if (diffStyle === 'line') {
    return isLeft ? tokenPackLineRemove : tokenPackLineAdd;
  }
  return tokenPackIntraline;
}

/**
 * Returns text colors for same/add/remove lines.
 * 동일/추가/제거 라인의 텍스트 색상을 반환합니다.
 *
 * @param kind - Simple diff kind. 단순 차이 종류입니다.
 * @returns CSS class string. CSS 클래스 문자열입니다.
 */
export function nonModifyTextClass(kind: SimpleDiff): string {
  if (kind === 'same') return 'text-textcolor';
  if (kind === 'add') return 'text-green-400';
  return 'text-red-400';
}

/**
 * Returns status label text for a card diff part.
 * 카드 차이 파트의 상태 라벨 텍스트를 반환합니다.
 *
 * @param kind - Card diff kind. 카드 차이 종류입니다.
 * @returns Status label. 상태 라벨입니다.
 */
export function cardStatusLabel(kind: 'add' | 'remove' | 'same' | 'modify'): string {
  if (kind === 'modify') return 'Modified';
  if (kind === 'add') return 'Added';
  if (kind === 'remove') return 'Removed';
  return 'Unchanged';
}

/**
 * Returns status badge classes for a card diff part.
 * 카드 차이 파트의 상태 배지 클래스를 반환합니다.
 *
 * @param kind - Card diff kind. 카드 차이 종류입니다.
 * @returns CSS class string. CSS 클래스 문자열입니다.
 */
export function cardStatusClass(kind: 'add' | 'remove' | 'same' | 'modify'): string {
  if (kind === 'modify') return 'bg-blue-500/15 text-blue-300 border-blue-500/40';
  if (kind === 'add') return 'bg-green-500/15 text-green-300 border-green-500/40';
  if (kind === 'remove') return 'bg-red-500/15 text-red-300 border-red-500/40';
  return 'bg-zinc-700/40 text-textcolor2 border-zinc-600/60';
}
