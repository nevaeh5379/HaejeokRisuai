import { describeBoundaryError } from "../boundaries/error";

export type AssetTuple = [string, string, string];

export type AssetFolder = {
  id: string;
  name: string;
  parentId?: string;
};

export type BatchRenameOptions = {
  pattern: string;
  replacement: string;
  flags?: string;
  startAt?: number;
};

export type BatchRenamePreviewItem = {
  originalIndex: number;
  oldName: string;
  newName: string;
  changed: boolean;
  error?: string;
};

export type BatchRenamePreview = {
  items: BatchRenamePreviewItem[];
  error: string;
  changedCount: number;
  conflictCount: number;
};

function formatSequenceToken(value: number, widthText?: string) {
  const width = widthText ? Number.parseInt(widthText, 10) : 0;
  return width > 0 ? String(value).padStart(width, "0") : String(value);
}

function expandSequenceTokens(
  value: string,
  sequence: number,
  originalIndex: number,
) {
  return value
    .replace(/\{n(?::(\d+))?\}/g, (_match: string, width?: string) =>
      formatSequenceToken(sequence, width),
    )
    .replace(/\{index(?::(\d+))?\}/g, (_match: string, width?: string) =>
      formatSequenceToken(originalIndex + 1, width),
    );
}

/**
 * Builds the invalid-regex fallback preview with an explanatory error.
 * 정규식이 잘못되었을 때 설명 오류를 담은 대체 미리보기를 생성함.
 */
function invalidRegexPreview(
  error: Error | string | object | null | undefined,
): BatchRenamePreview {
  return {
    items: [],
    error: describeBoundaryError(error, "Invalid regular expression"),
    changedCount: 0,
    conflictCount: 0,
  };
}

/**
 * Builds one preview item per target index, applying pattern and tokens.
 * 대상 인덱스마다 항목 하나를 만들어 패턴과 토큰을 적용함.
 */
function buildPreviewItems(
  assets: AssetTuple[],
  uniqueTargets: number[],
  regex: RegExp,
  options: BatchRenameOptions,
): BatchRenamePreviewItem[] {
  return uniqueTargets.map((originalIndex, sequenceIndex) => {
    const oldName = assets[originalIndex][0];
    const perItemRegex = new RegExp(regex.source, regex.flags);
    const replaced = oldName.replace(perItemRegex, options.replacement);
    const newName = expandSequenceTokens(
      replaced,
      (options.startAt ?? 1) + sequenceIndex,
      originalIndex,
    ).trim();
    return { originalIndex, oldName, newName, changed: oldName !== newName };
  });
}

/**
 * Groups final names (renamed or untouched) by owner indices.
 * 최종 이름(변경됨 또는 그대로)을 소유자 인덱스별로 그룹화함.
 */
function groupFinalNameOwners(
  assets: AssetTuple[],
  targetSet: Set<number>,
  items: BatchRenamePreviewItem[],
): Map<string, number[]> {
  const previewByIndex = new Map(
    items.map((item) => [item.originalIndex, item]),
  );
  const finalNameOwners = new Map<string, number[]>();
  for (let index = 0; index < assets.length; index++) {
    const previewItem = targetSet.has(index)
      ? previewByIndex.get(index)
      : undefined;
    const finalName = previewItem?.newName ?? assets[index][0];
    const owners = finalNameOwners.get(finalName) ?? [];
    owners.push(index);
    finalNameOwners.set(finalName, owners);
  }
  return finalNameOwners;
}

/**
 * Marks empty and duplicate preview names in place and counts conflicts.
 * 빈 이름과 중복 이름을 제자리에서 표시하고 충돌 수를 셈.
 */
function markRenameConflicts(
  items: BatchRenamePreviewItem[],
  finalNameOwners: Map<string, number[]>,
): number {
  let conflictCount = 0;
  for (const item of items) {
    if (!item.newName) {
      item.error = "Name cannot be empty";
      conflictCount++;
      continue;
    }
    const owners = finalNameOwners.get(item.newName) ?? [];
    if (owners.length > 1) {
      item.error = `Duplicate name (${owners.length} assets)`;
      conflictCount++;
    }
  }
  return conflictCount;
}

export function buildBatchRenamePreview(
  assets: AssetTuple[],
  targetIndices: number[],
  options: BatchRenameOptions,
): BatchRenamePreview {
  const flags = options.flags ?? "";
  let regex: RegExp;
  try {
    regex = new RegExp(options.pattern, flags);
  } catch (error) {
    return invalidRegexPreview(
      error instanceof Error ? error : "Invalid regular expression",
    );
  }

  const uniqueTargets = Array.from(new Set(targetIndices)).filter(
    (index) => index >= 0 && index < assets.length,
  );
  const items = buildPreviewItems(assets, uniqueTargets, regex, options);
  const finalNameOwners = groupFinalNameOwners(
    assets,
    new Set(uniqueTargets),
    items,
  );
  const conflictCount = markRenameConflicts(items, finalNameOwners);

  return {
    items,
    error: "",
    changedCount: items.filter((item) => item.changed).length,
    conflictCount,
  };
}

export function applyBatchRenamePreview(
  assets: AssetTuple[],
  preview: BatchRenamePreview,
): AssetTuple[] {
  if (preview.error || preview.conflictCount > 0) return assets;
  const names = new Map(
    preview.items
      .filter((item) => item.changed)
      .map((item) => [item.originalIndex, item.newName]),
  );
  return assets.map((asset, index) => {
    const nextName = names.get(index);
    return nextName === undefined ? asset : [nextName, asset[1], asset[2]];
  });
}

export function selectAssetRange(
  orderedIndices: number[],
  anchorIndex: number,
  targetIndex: number,
): number[] {
  const anchorPosition = orderedIndices.indexOf(anchorIndex);
  const targetPosition = orderedIndices.indexOf(targetIndex);
  if (anchorPosition < 0 || targetPosition < 0) return [targetIndex];
  const start = Math.min(anchorPosition, targetPosition);
  const end = Math.max(anchorPosition, targetPosition);
  return orderedIndices.slice(start, end + 1);
}

export function remapAssetFolderAssignments(
  assignments: Record<string, string> | undefined,
  renames: Array<{ oldName: string; newName: string }>,
): Record<string, string> {
  const next = { ...(assignments ?? {}) };
  for (const { oldName, newName } of renames) {
    if (oldName === newName || !(oldName in next)) continue;
    const folderId = next[oldName];
    delete next[oldName];
    next[newName] = folderId;
  }
  return next;
}

export function stripAdditionalAssetFolderMetadata(
  character: Record<string, string>,
): Record<string, string> {
  const copy = { ...character };
  delete copy.additionalAssetFolders;
  delete copy.additionalAssetFolderAssignments;
  return copy;
}

export function collectAssetFolderSubtree(
  folders: AssetFolder[],
  rootId: string,
): Set<string> {
  const result = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of folders) {
      if (
        folder.parentId &&
        result.has(folder.parentId) &&
        !result.has(folder.id)
      ) {
        result.add(folder.id);
        changed = true;
      }
    }
  }
  return result;
}
