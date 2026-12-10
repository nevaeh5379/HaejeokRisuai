import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import {
  changeColorScheme,
  updateColorScheme,
  updateTextThemeAndCSS,
  type ColorScheme,
} from "src/ts/gui/colorscheme";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);

export const appearanceApi = {
  changeColorScheme: (name: string) => {
    logger.debug("changing color scheme: {name}", { name });
    changeColorScheme(name);
  },
  setColorScheme: (scheme: ColorScheme) => {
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

    if (scheme.type !== "light" && scheme.type !== "dark") {
      throw new Error('Invalid color scheme type: must be "light" or "dark"');
    }

    appSettings.colorSchemeName = "custom";
    appSettings.customColorScheme = scheme;
    appSettings.colorScheme = scheme;
    updateColorScheme();
  },
  getColorScheme: () => {
    logger.debug("getting color scheme");
    return {
      name: appSettings.colorSchemeName,
      scheme: $state.snapshot(appSettings.colorScheme),
    };
  },
  changeTextTheme: (name: string) => {
    logger.debug("changing text theme: {name}", { name });
    if (!["standard", "highcontrast"].includes(name)) {
      throw new Error(`Invalid text theme: ${name}`);
    }

    appSettings.textTheme = name;
    updateTextThemeAndCSS();
  },
  setCustomTextTheme: (theme: {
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

    appSettings.textTheme = "custom";
    appSettings.customTextTheme = theme;
    updateTextThemeAndCSS();
  },
  getTextTheme: () => {
    logger.debug("getting text theme");
    return {
      name: appSettings.textTheme,
      customTheme: $state.snapshot(appSettings.customTextTheme),
    };
  },
};
