import { defaultColorScheme } from "@risuai/protocol/domain/colorScheme.ts";
import {
  changeColorScheme,
  updateColorScheme,
  updateTextThemeAndCSS,
  type ColorScheme,
} from "src/ts/gui/colorscheme";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);

const fallbackCustomTextTheme = {
  FontColorStandard: "",
  FontColorBold: "",
  FontColorItalic: "",
  FontColorItalicBold: "",
  FontColorQuote1: "",
  FontColorQuote2: "",
};

export const appearanceApi = {
  changeColorScheme: (name: string) => {
    logger.debug("changing color scheme: {name}", { name });
    return changeColorScheme(name);
  },
  setColorScheme: async (scheme: ColorScheme) => {
    logger.debug("setting color scheme");
    const requiredKeys = [
      "bgcolor",
      "darkbg",
      "borderc",
      "selected",
      "draculared",
      "textcolor",
      "textcolor2",
      "darkBorderc",
      "darkbutton",
      "type",
    ] as const;
    for (const key of requiredKeys) {
      if (typeof scheme[key] !== "string") {
        throw new Error(`Invalid color scheme: missing or invalid '${key}'`);
      }
    }

    const schemeType: unknown = scheme.type;
    if (schemeType !== "light" && schemeType !== "dark") {
      throw new Error('Invalid color scheme type: must be "light" or "dark"');
    }

    const sql = await getSqlStorage();
    await sql.setting.set("colorSchemeName", "custom");
    await sql.setting.set("customColorScheme", scheme);
    await sql.setting.set("colorScheme", scheme);
    await updateColorScheme();
  },
  getColorScheme: async () => {
    logger.debug("getting color scheme");
    const sql = await getSqlStorage();
    const values = await sql.setting.getMany([
      "colorSchemeName",
      "colorScheme",
    ]);
    return {
      name: values.colorSchemeName ?? "",
      scheme: $state.snapshot(values.colorScheme ?? defaultColorScheme),
    };
  },
  changeTextTheme: async (name: string) => {
    logger.debug("changing text theme: {name}", { name });
    if (!["standard", "highcontrast"].includes(name)) {
      throw new Error(`Invalid text theme: ${name}`);
    }

    const sql = await getSqlStorage();
    await sql.setting.set("textTheme", name);
    await updateTextThemeAndCSS();
  },
  setCustomTextTheme: async (theme: {
    FontColorStandard: string;
    FontColorBold: string;
    FontColorItalic: string;
    FontColorItalicBold: string;
    FontColorQuote1: string;
    FontColorQuote2: string;
  }) => {
    logger.debug("setting custom text theme");
    const requiredKeys = [
      "FontColorStandard",
      "FontColorBold",
      "FontColorItalic",
      "FontColorItalicBold",
      "FontColorQuote1",
      "FontColorQuote2",
    ] as const;
    for (const key of requiredKeys) {
      if (typeof theme[key] !== "string") {
        throw new Error(`Invalid text theme: missing or invalid '${key}'`);
      }
    }

    const sql = await getSqlStorage();
    await sql.setting.set("textTheme", "custom");
    await sql.setting.set("customTextTheme", theme);
    await updateTextThemeAndCSS();
  },
  getTextTheme: async () => {
    logger.debug("getting text theme");
    const sql = await getSqlStorage();
    const values = await sql.setting.getMany([
      "textTheme",
      "customTextTheme",
    ]);
    return {
      name: values.textTheme ?? "",
      customTheme: $state.snapshot(
        values.customTextTheme ?? fallbackCustomTextTheme,
      ),
    };
  },
};
