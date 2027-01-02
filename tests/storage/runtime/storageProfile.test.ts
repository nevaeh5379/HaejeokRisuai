import { afterEach, describe, expect, it } from "vitest";
import {
  STORAGE_PROFILE_KEY,
  StorageProfileFactory,
  StorageProfileRepository,
} from "../../../frontend/ts/storage/runtime/storageProfile";

describe("StorageProfileRepository.default", () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );

  afterEach(() => {
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  it("accepts a browser-like localStorage instance with extra properties and stored keys", () => {
    const entries = new Map<string, string>();
    const proto = {
      getItem(key: string): string | null {
        return entries.get(key) ?? null;
      },
      setItem(key: string, value: string): void {
        entries.set(key, value);
      },
      removeItem(key: string): void {
        entries.delete(key);
      },
      clear(): void {
        entries.clear();
      },
      key(index: number): string | null {
        return Array.from(entries.keys())[index] ?? null;
      },
    };
    const fakeBrowserStorage = Object.assign(Object.create(proto), {
      length: 1,
      unrelatedAppKey: "value",
    });

    Object.defineProperty(globalThis, "localStorage", {
      value: fakeBrowserStorage,
      configurable: true,
      writable: true,
    });

    const repo = StorageProfileRepository.default();
    repo.save(StorageProfileFactory.local());
    expect(entries.has(STORAGE_PROFILE_KEY)).toBe(true);
    expect(repo.load()).toEqual({ version: 1, mode: "local" });
    repo.clear();
    expect(repo.load()).toBeNull();
  });
});
