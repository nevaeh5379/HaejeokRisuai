import { expect, test } from "vitest";
import { stripThoughts } from "src/ts/process/chat/chatTitleText";

test("stripThoughts drops closed and unclosed reasoning blocks", () => {
  expect(stripThoughts("<Thoughts>\nplan\n</Thoughts>\nRainy Café")).toBe(
    "Rainy Café",
  );
  expect(stripThoughts("<think>a</think>Title")).toBe("Title");
  expect(stripThoughts("Title<thinking>cut off")).toBe("Title");
  expect(stripThoughts("Plain title")).toBe("Plain title");
});
