import { describe, expect, it } from "vitest";
import {
  buildSidebarOrderedMainMenuItems,
  flattenSidebarOrderedCharacters,
} from "./mainMenuCharacters";

describe("mainMenuCharacters sidebar ordering", () => {
  const chars = [
    { chaId: "a", name: "Alpha" },
    { chaId: "b", name: "Beta" },
    { chaId: "c", name: "Gamma" },
    { chaId: "d", name: "Delta", trashTime: 123 },
  ];

  const order = [
    "c",
    {
      id: "f1",
      name: "Folder 1",
      color: "blue",
      data: ["b", "a"],
    },
  ];

  it("orders characters and folders according to characterOrder and omits trashed items", () => {
    const items = buildSidebarOrderedMainMenuItems(chars, order);
    expect(items).toHaveLength(2);
    expect(items[0].type).toBe("character");
    if (items[0].type === "character") {
      expect(items[0].char.chaId).toBe("c");
    }
    expect(items[1].type).toBe("folder");
    if (items[1].type === "folder") {
      expect(items[1].name).toBe("Folder 1");
      expect(items[1].items.map((e) => e.char.chaId)).toEqual(["b", "a"]);
    }
  });

  it("separates hidden characters cleanly via includePredicate", () => {
    const hidden = new Set(["b"]);
    const visibleFlat = flattenSidebarOrderedCharacters(chars, order, {
      includePredicate: (c) => !hidden.has(c.chaId),
    });
    expect(visibleFlat.map((e) => e.char.chaId)).toEqual(["c", "a"]);

    const hiddenFlat = flattenSidebarOrderedCharacters(chars, order, {
      includePredicate: (c) => hidden.has(c.chaId),
    });
    expect(hiddenFlat.map((e) => e.char.chaId)).toEqual(["b"]);
  });
});
