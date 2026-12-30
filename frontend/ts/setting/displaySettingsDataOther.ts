/**
 * Display Settings Data (Other)
 *
 * Miscellaneous display settings items split out to keep each module small.
 * 모듈 크기를 유지하기 위해 분리한 기타 표시 설정 항목들.
 */

import type { SettingItem } from "./types";
import { changeFullscreen } from "../util/util";
import { updateTextThemeAndCSS } from "../gui/colorscheme";
import { isCapacitorAndroid } from "../core/platform";
import { syncMobileGUI } from "../core/stores.svelte";

export const displayOtherSettingsItems: SettingItem[] = [
  {
    id: "display.waitingMinigame",
    type: "check",
    labelKey: "waitingMinigame",
    bindKey: "waitingMinigame",
    keywords: ["minigame", "dino", "waiting", "게임"],
  },
  {
    id: "display.useLiquidLoadingSpinner",
    type: "check",
    labelKey: "useLiquidLoadingSpinner",
    bindKey: "useLiquidLoadingSpinner",
    keywords: ["spinner", "loading", "liquid", "스피너", "로딩"],
  },
  {
    id: "display.fullScreen",
    type: "check",
    labelKey: "fullscreen",
    bindKey: "fullScreen",
    onChange: () => { void changeFullscreen(); },
    keywords: ["fullscreen"],
  },
  {
    id: "display.autoHideAndroidNavigationBar",
    type: "check",
    labelKey: "autoHideAndroidNavigationBar",
    bindKey: "autoHideAndroidNavigationBar",
    condition: () => isCapacitorAndroid,
    keywords: ["android", "navigation", "bar", "immersive", "chat"],
  },
  {
    id: "display.autoHideAndroidNavigationBarInSidebar",
    type: "check",
    labelKey: "autoHideAndroidNavigationBarInSidebar",
    bindKey: "autoHideAndroidNavigationBarInSidebar",
    condition: () => isCapacitorAndroid,
    keywords: ["android", "navigation", "bar", "immersive", "sidebar"],
  },
  {
    id: "display.showMemoryLimit",
    type: "check",
    labelKey: "showMemoryLimit",
    bindKey: "showMemoryLimit",
    keywords: ["memory", "limit"],
  },
  {
    id: "display.showFirstMessagePages",
    type: "check",
    labelKey: "showFirstMessagePages",
    bindKey: "showFirstMessagePages",
    keywords: ["first", "message", "pages"],
  },
  {
    id: "display.showChatTabs",
    type: "check",
    labelKey: "showChatTabs",
    bindKey: "showChatTabs",
    keywords: ["chat", "tabs", "tab", "ui", "탭"],
  },
  {
    id: "display.chatEdgeFade",
    type: "check",
    labelKey: "chatEdgeFade",
    helpKey: "chatEdgeFadeDesc",
    bindKey: "chatEdgeFade",
    keywords: [
      "chat",
      "edge",
      "fade",
      "blur",
      "mask",
      "페이드",
      "경계",
      "흐림",
    ],
  },
  {
    id: "display.chatEdgeFadeCurve",
    type: "select",
    labelKey: "chatEdgeFadeCurve",
    bindKey: "chatEdgeFadeCurve",
    condition: (ctx) => !!ctx.db.chatEdgeFade,
    options: {
      selectOptions: [
        {
          value: "cosine",
          labelKey: "chatEdgeFadeCurveCosine",
          label: "Cosine",
        },
        {
          value: "ease-out",
          labelKey: "chatEdgeFadeCurveEaseOut",
          label: "Ease-out",
        },
        {
          value: "linear",
          labelKey: "chatEdgeFadeCurveLinear",
          label: "Linear",
        },
        {
          value: "buffered",
          labelKey: "chatEdgeFadeCurveBuffered",
          label: "Buffered",
        },
      ],
    },
    keywords: ["chat", "edge", "fade", "curve", "페이드", "곡선", "코사인"],
  },
  {
    id: "display.chatEdgeFadeSize",
    type: "slider",
    labelKey: "chatEdgeFadeSize",
    bindKey: "chatEdgeFadeSize",
    condition: (ctx) => !!ctx.db.chatEdgeFade,
    options: {
      min: 24,
      max: 96,
      step: 4,
      customText: (value) => `${value}px`,
    },
    keywords: ["chat", "edge", "fade", "size", "페이드", "크기"],
  },
  {
    id: "display.chatEdgeFadeFromBottom",
    type: "check",
    labelKey: "chatEdgeFadeFromBottom",
    helpKey: "chatEdgeFadeFromBottomDesc",
    bindKey: "chatEdgeFadeFromBottom",
    condition: (ctx) => !!ctx.db.chatEdgeFade,
    keywords: [
      "chat",
      "edge",
      "fade",
      "bottom",
      "input",
      "페이드",
      "경계",
      "하단",
      "바닥",
      "입력칸",
    ],
  },
  {
    id: "display.fixedChatTextareaBottomCover",
    type: "check",
    labelKey: "fixedChatTextareaBottomCover",
    helpKey: "fixedChatTextareaBottomCoverDesc",
    bindKey: "fixedChatTextareaBottomCover",
    condition: (ctx) => !!ctx.db.fixedChatTextarea,
    keywords: [
      "chat",
      "bottom",
      "cover",
      "input",
      "fixed",
      "textarea",
      "차단막",
      "하단",
      "가림",
      "바닥",
      "입력칸",
      "고정",
    ],
  },
  {
    id: "display.hideRealm",
    type: "check",
    labelKey: "hideRealm",
    bindKey: "hideRealm",
    keywords: ["realm", "hide"],
  },
  {
    id: "display.hideAllImages",
    type: "check",
    labelKey: "hideAllImages",
    helpKey: "hideAllImagesDesc",
    bindKey: "hideAllImages",
    keywords: ["images", "hide"],
  },
  {
    id: "display.showFolderName",
    type: "check",
    labelKey: "showFolderNameInIcon",
    bindKey: "showFolderName",
    keywords: ["folder", "name", "icon"],
  },
  {
    id: "display.customBackground",
    type: "custom",
    componentId: "CustomBackgroundToggle",
    keywords: ["custom", "background"],
  },
  {
    id: "display.playMessage",
    type: "check",
    labelKey: "playMessage",
    helpKey: "msgSound",
    bindKey: "playMessage",
    keywords: ["message", "sound"],
  },
  {
    id: "display.playMessageOnTranslateEnd",
    type: "check",
    labelKey: "playMessageOnTranslateEnd",
    bindKey: "playMessageOnTranslateEnd",
    keywords: ["translate", "sound"],
  },
  {
    id: "display.roundIcons",
    type: "check",
    labelKey: "roundIcons",
    bindKey: "roundIcons",
    keywords: ["round", "icons"],
  },
  {
    id: "display.textScreenColor",
    type: "custom",
    componentId: "NullableTextColorToggle",
    componentProps: {
      field: "textScreenColor",
      labelKey: "textBackgrounds",
      defaultColor: "#121212",
    },
    keywords: ["text", "background", "color"],
  },
  {
    id: "display.textBorder",
    type: "check",
    labelKey: "textBorder",
    bindKey: "textBorder",
    keywords: ["text", "border"],
  },
  {
    id: "display.textScreenRounded",
    type: "check",
    labelKey: "textScreenRound",
    bindKey: "textScreenRounded",
    keywords: ["text", "round"],
  },
  {
    id: "display.showSavingIcon",
    type: "check",
    labelKey: "showSavingIcon",
    bindKey: "showSavingIcon",
    keywords: ["saving", "icon"],
  },
  {
    id: "display.generationStatsPosition",
    type: "select",
    labelKey: "generationStatsPosition",
    bindKey: "generationStatsPosition",
    classes: "mt-4",
    keywords: [
      "generation",
      "stats",
      "float",
      "floating",
      "position",
      "생성",
      "통계",
      "플로팅",
      "플러팅",
      "대기",
      "위치",
    ],
    options: {
      selectOptions: [
        {
          value: "bottom-right",
          labelKey: "generationStatsPositionBottomRight",
        },
        {
          value: "bottom-left",
          labelKey: "generationStatsPositionBottomLeft",
        },
        {
          value: "top-right",
          labelKey: "generationStatsPositionTopRight",
        },
        {
          value: "top-left",
          labelKey: "generationStatsPositionTopLeft",
        },
        {
          value: "off",
          labelKey: "generationStatsPositionOff",
        },
      ],
    },
  },
  {
    id: "display.showPromptComparison",
    type: "check",
    labelKey: "showPromptComparison",
    bindKey: "showPromptComparison",
    keywords: ["prompt", "comparison"],
  },
  {
    id: "display.textScreenBorder",
    type: "custom",
    componentId: "NullableTextColorToggle",
    componentProps: {
      field: "textScreenBorder",
      labelKey: "textScreenBorder",
      defaultColor: "#121212",
    },
    keywords: ["text", "screen", "border", "color"],
  },
  {
    id: "display.useChatCopy",
    type: "check",
    labelKey: "useChatCopy",
    bindKey: "useChatCopy",
    keywords: ["chat", "copy"],
  },
  {
    id: "display.useAdditionalAssetsPreview",
    type: "check",
    labelKey: "useAdditionalAssetsPreview",
    bindKey: "useAdditionalAssetsPreview",
    keywords: ["additional", "assets", "preview"],
  },
  {
    id: "display.useLegacyGUI",
    type: "check",
    labelKey: "useLegacyGUI",
    bindKey: "useLegacyGUI",
    keywords: ["legacy", "gui"],
  },
  {
    id: "display.hideApiKey",
    type: "check",
    labelKey: "hideApiKeys",
    bindKey: "hideApiKey",
    keywords: ["api", "key", "hide"],
  },
  {
    id: "display.unformatQuotes",
    type: "check",
    labelKey: "unformatQuotes",
    bindKey: "unformatQuotes",
    keywords: ["quotes"],
  },
  {
    id: "display.blockquoteStyling",
    type: "check",
    labelKey: "blockquoteStyling",
    bindKey: "blockquoteStyling",
    keywords: ["blockquote", "quote"],
  },
  {
    id: "display.customQuotes",
    type: "check",
    labelKey: "customQuotes",
    bindKey: "customQuotes",
    keywords: ["custom", "quotes"],
  },
  {
    id: "display.leadingDoubleQuote",
    type: "text",
    labelKey: "leadingDoubleQuote",
    bindKey: "customQuotesData",
    condition: (ctx) => !!ctx.db.customQuotes,
    getValue: ({ db }) => db.customQuotesData?.[0] ?? "",
    setValue: ({ db }, value: unknown) => {
      if (typeof value !== "string") return;
      const next: [string, string, string, string] = [
        ...(db.customQuotesData ?? ['"', '"', "'", "'"]),
      ];
      next[0] = value;
      db.customQuotesData = next;
    },
    keywords: ["quote", "double", "leading"],
  },
  {
    id: "display.trailingDoubleQuote",
    type: "text",
    labelKey: "trailingDoubleQuote",
    bindKey: "customQuotesData",
    condition: (ctx) => !!ctx.db.customQuotes,
    getValue: ({ db }) => db.customQuotesData?.[1] ?? "",
    setValue: ({ db }, value: unknown) => {
      if (typeof value !== "string") return;
      const next: [string, string, string, string] = [
        ...(db.customQuotesData ?? ['"', '"', "'", "'"]),
      ];
      next[1] = value;
      db.customQuotesData = next;
    },
    keywords: ["quote", "double", "trailing"],
  },
  {
    id: "display.leadingSingleQuote",
    type: "text",
    labelKey: "leadingSingleQuote",
    bindKey: "customQuotesData",
    condition: (ctx) => !!ctx.db.customQuotes,
    getValue: ({ db }) => db.customQuotesData?.[2] ?? "",
    setValue: ({ db }, value: unknown) => {
      if (typeof value !== "string") return;
      const next: [string, string, string, string] = [
        ...(db.customQuotesData ?? ['"', '"', "'", "'"]),
      ];
      next[2] = value;
      db.customQuotesData = next;
    },
    keywords: ["quote", "single", "leading"],
  },
  {
    id: "display.trailingSingleQuote",
    type: "text",
    labelKey: "trailingSingleQuote",
    bindKey: "customQuotesData",
    condition: (ctx) => !!ctx.db.customQuotes,
    getValue: ({ db }) => db.customQuotesData?.[3] ?? "",
    setValue: ({ db }, value: unknown) => {
      if (typeof value !== "string") return;
      const next: [string, string, string, string] = [
        ...(db.customQuotesData ?? ['"', '"', "'", "'"]),
      ];
      next[3] = value;
      db.customQuotesData = next;
    },
    keywords: ["quote", "single", "trailing"],
  },
  {
    id: "display.betaMobileGUI",
    type: "check",
    labelKey: "betaMobileGUI",
    helpKey: "betaMobileGUI",
    bindKey: "betaMobileGUI",
    keywords: ["beta", "mobile", "gui"],
    onChange: (val: unknown) => {
      if (typeof val === "boolean") syncMobileGUI(val);
    },
  },
  {
    id: "display.menuSideBar",
    type: "check",
    labelKey: "menuSideBar",
    bindKey: "menuSideBar",
    keywords: ["menu", "sidebar"],
  },
  {
    id: "display.newSidebarUI",
    type: "check",
    labelKey: "newSidebarUI",
    bindKey: "newSidebarUI",
    keywords: ["new", "sidebar", "ui", "minimal"],
  },
  {
    id: "display.sidebarLavaLamp",
    type: "check",
    labelKey: "sidebarLavaLamp",
    bindKey: "sidebarLavaLamp",
    keywords: ["sidebar", "lava", "lamp", "effect", "background"],
  },
  {
    id: "display.sidebarElasticBorder",
    type: "check",
    labelKey: "sidebarElasticBorder",
    bindKey: "sidebarElasticBorder",
    keywords: ["sidebar", "elastic", "border", "wave", "physics", "effect"],
  },
  {
    id: "display.notification",
    type: "custom",
    componentId: "NotificationToggle",
    keywords: ["notification"],
  },
  {
    id: "display.resizeTextarea",
    type: "check",
    labelKey: "resizeTextarea",
    bindKey: "resizeTextarea",
    keywords: ["textarea", "resize"],
  },
  {
    id: "display.useChatSticker",
    type: "check",
    labelKey: "useChatSticker",
    helpKey: "unrecommended",
    helpUnrecommended: true,
    bindKey: "useChatSticker",
    condition: (ctx) => !!ctx.db.showUnrecommended,
    keywords: ["chat", "sticker"],
  },
  {
    id: "display.customCSS",
    type: "textarea",
    labelKey: "customCSS",
    helpKey: "customCSS",
    bindKey: "customCSS",
    classes: "mt-4",
    onChange: () => { void updateTextThemeAndCSS(); },
    keywords: ["custom", "css"],
  },
];
