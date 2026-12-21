import type { PromptItem } from "@risuai/protocol/domain/promptTypes.ts";

interface PromptItemScan {
  isNote: boolean;
  isMain: boolean;
  isDescription: boolean;
  isLorebook: boolean;
  chatStart: number | null;
  chatEnd: number | null;
  reachEnd: boolean;
}

const EMPTY_SCAN: PromptItemScan = {
  isNote: false,
  isMain: false,
  isDescription: false,
  isLorebook: false,
  chatStart: null,
  chatEnd: null,
  reachEnd: false,
};

function scanPromptItem(c: PromptItem): PromptItemScan {
  if (c.type === "jailbreak" || c.type === "plain") {
    return {
      ...EMPTY_SCAN,
      isNote: c.type2 === "globalNote",
      isMain: c.type2 === "main",
    };
  }
  if (c.type === "description") return { ...EMPTY_SCAN, isDescription: true };
  if (c.type === "lorebook") return { ...EMPTY_SCAN, isLorebook: true };
  if (c.type === "chat" && c.rangeStart !== -1000) {
    return {
      ...EMPTY_SCAN,
      chatStart: c.rangeStart !== 0 ? c.rangeStart : null,
      chatEnd: c.rangeEnd !== "end" ? c.rangeEnd : null,
      reachEnd: c.rangeEnd === "end",
    };
  }
  return EMPTY_SCAN;
}

interface TemplateWarningsInput {
  mainPrompts: number;
  notePrompts: number;
  startRanges: number[];
  endRanges: number[];
  hasDescription: boolean;
  hasLorebook: boolean;
  reachEnd: boolean;
}

function unresolvedRanges(startRanges: number[], endRanges: number[]): number[] {
  return startRanges
    .filter((x) => !endRanges.includes(x))
    .concat(endRanges.filter((x) => !startRanges.includes(x)));
}

function buildTemplateWarnings(input: TemplateWarningsInput): string[] {
  const warnings: string[] = [];

  if (input.mainPrompts === 0) warnings.push("No main prompt entry found");

  if (input.mainPrompts > 1) {
    warnings.push(
      "Multiple main prompt entries found, this can result in unexpected behavior",
    );
  }

  if (input.notePrompts === 0) warnings.push("No global notes entry found");

  if (input.notePrompts > 1) {
    warnings.push(
      "Multiple global notes entries found, this can result in unexpected behavior",
    );
  }

  if (!input.hasDescription) warnings.push("No description entry found");

  if (!input.hasLorebook) warnings.push("No lorebook entry found");

  if (!input.reachEnd) {
    warnings.push('No chat entry found with range end set to "Until chat end"');
  }

  const unresolved = unresolvedRanges(input.startRanges, input.endRanges);

  if (unresolved.length > 0) {
    warnings.push(`Chat are not connected: [${unresolved.join(", ")}]`);
  }

  return warnings;
}

export function templateCheck(temp: PromptItem[] | undefined) {
  if (!temp) return [];

  const scans = temp.map(scanPromptItem);
  const startRanges: number[] = [];
  const endRanges: number[] = [];
  let reachEnd = false;
  let mainPrompts = 0;
  let notePrompts = 0;

  for (const scan of scans) {
    if (scan.isNote) notePrompts++;
    if (scan.isMain) mainPrompts++;
    if (scan.chatStart !== null) startRanges.push(scan.chatStart);
    if (scan.chatEnd !== null) endRanges.push(scan.chatEnd);
    if (scan.reachEnd) reachEnd = true;
  }

  return buildTemplateWarnings({
    mainPrompts,
    notePrompts,
    startRanges,
    endRanges,
    hasDescription: scans.some((scan) => scan.isDescription),
    hasLorebook: scans.some((scan) => scan.isLorebook),
    reachEnd,
  });
}