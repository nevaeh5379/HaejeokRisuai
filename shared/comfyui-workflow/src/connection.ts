// Adapted from Comfy-Org/ComfyUI_frontend, revision 6b0f2bd013fa16c33932085ba519cf8967b03fa7.
// Upstream source: LiteGraph.isValidConnection excerpt
import type { SlotType } from "./types";

/** Wildcard and empty slot types are equivalent to the untyped `0` slot. */
function normalizeSlotType(type: SlotType): SlotType {
  if (type == "" || type === "*") return 0;
  return type;
}

/** Lower-cased string form used for comma-separated multi-type matching. */
function toLowerString(type: SlotType): string {
  return String(type).toLowerCase();
}

function matchesSimpleType(
  a: SlotType,
  b: SlotType,
  event: number,
  action: number,
): boolean {
  if (!a || !b) return true;
  return a == b || (a == event && b == action);
}

function hasValidTypeCombination(
  typesA: string,
  typesB: string,
  isValid: (a: SlotType, b: SlotType) => boolean,
): boolean {
  for (const a of typesA.split(",")) {
    for (const b of typesB.split(",")) {
      if (isValid(a, b)) return true;
    }
  }
  return false;
}

export const LiteGraph = {
  EVENT: -1,
  ACTION: -1,
  isValidConnection(typeA: SlotType, typeB: SlotType): boolean {
    const a = normalizeSlotType(typeA);
    const b = normalizeSlotType(typeB);
    // If generic in/output, matching types (valid for triggers), or event/action types
    if (matchesSimpleType(a, b, this.EVENT, this.ACTION)) return true;

    // Enforce string type to handle toLowerCase call (-1 number not ok)
    const stringA = toLowerString(a);
    const stringB = toLowerString(b);

    // For nodes supporting multiple connection types
    if (!stringA.includes(",") && !stringB.includes(",")) {
      return stringA == stringB;
    }

    // Check all permutations to see if one is valid
    return hasValidTypeCombination(stringA, stringB, (x, y) =>
      this.isValidConnection(x, y),
    );
  },
};