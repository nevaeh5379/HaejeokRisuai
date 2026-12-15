import { describe, expect, it } from "vitest";
import {
  buildSidebarOrderedMainMenuItems,
  flattenSidebarOrderedCharacters,
} from "src/lib/UI/mainMenuCharacters";
import type { folder } from "src/ts/storage/database/schema";

type TestChar = {
  chaId: string;
  name: string;
  trashTime?: number | null;
};

describe("MainMenu sidebar-ordered character layout", () => {
  const chars: TestChar[] = [
    { chaId: "a", name: "Alpha" },
    { chaId: "b", name: "Beta" },
    { chaId: "c", name: "Gamma" },
    { chaId: "d", name: "Delta", trashTime: 123456 },
    { chaId: "e", name: "Epsilon" },
  ];

  const folderItem: folder = {
    id: "folder-1",
    name: "Favorites Folder",
    color: "blue",
    data: ["c", "a"],
  };

  it("orders characters and folders according to characterOrder and appends unordered active characters", () => {
    const items = buildSidebarOrderedMainMenuItems(chars, [folderItem, "b"]);

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      type: "folder",
      id: "folder-1",
      name: "Favorites Folder",
      color: "blue",
    });
    if (items[0].type === "folder") {
      expect(items[0].items.map(({ char, index }) => [char.chaId, index])).toEqual([
        ["c", 2],
        ["a", 0],
      ]);
    }
    expect(items[1]).toMatchObject({ type: "character", index: 1 });
    expect(items[2]).toMatchObject({ type: "character", index: 4 });
  });

  it("omits hidden characters from folders and hides empty folders", () => {
    const hidden = new Set(["a", "c"]);
    const items = buildSidebarOrderedMainMenuItems(chars, [folderItem, "b"], {
      includePredicate: (char) => !hidden.has(char.chaId),
    });

    expect(items.map((item) => (item.type === "folder" ? item.id : item.char.chaId))).toEqual([
      "b",
      "e",
    ]);
  });

  it("flattens hidden characters in sidebar order when showing hidden characters separately", () => {
    const hidden = new Set(["a", "b", "c"]);
    const hiddenEntries = flattenSidebarOrderedCharacters(chars, [folderItem, "b"], {
      includePredicate: (char) => hidden.has(char.chaId),
    });

    expect(hiddenEntries.map(({ char, index }) => [char.chaId, index])).toEqual([
      ["c", 2],
      ["a", 0],
      ["b", 1],
    ]);
  });
});
