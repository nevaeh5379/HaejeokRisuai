import { afterEach, describe, expect, it } from "vitest";
import { changeLanguage, getHelpMessage, getLocale, resolveLocale } from "./index";
import * as m from "src/paraglide/messages";

describe("Paraglide i18n runtime", () => {
  afterEach(async () => {
    await changeLanguage("en");
  });

  it("resolves legacy cn alias and falls back to en for unknown locales", () => {
    expect(resolveLocale("cn")).toBe("zh-Hans");
    expect(resolveLocale("ko")).toBe("ko");
    expect(resolveLocale("zh-Hant")).toBe("zh-Hant");
    expect(resolveLocale("unknown-locale")).toBe("en");
  });

  it("switches locales without reloading and translates messages", async () => {
    await changeLanguage("en");
    expect(getLocale()).toBe("en");
    const enLabel = m.language();

    await changeLanguage("ko");
    expect(getLocale()).toBe("ko");
    const koLabel = m.language();
    expect(koLabel).not.toBe(enLabel);

    await changeLanguage("cn");
    expect(getLocale()).toBe("zh-Hans");
    expect(m.language()).toBeTruthy();
  });

  it("handles parameterized and match-variant messages", async () => {
    await changeLanguage("en");
    expect(m.storageDeleteConfirm({ count: 3 })).toContain("3");
    expect(m.inlayMigrationDone({ count: 0 })).toContain("already stored");
    expect(m.inlayMigrationDone({ count: 5 })).toContain("5");
  });

  it("looks up help messages by key", async () => {
    await changeLanguage("en");
    expect(getHelpMessage("imggen")).toContain("{{slot}}");
    expect(getHelpMessage("nonexistent_key")).toBe("");
  });
});
