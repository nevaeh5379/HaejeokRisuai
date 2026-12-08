import * as monaco from "monaco-editor";
import { defaultCBSRegisterArg, registerCBS } from "src/ts/cbs";
import { decorators } from "src/ts/gui/highlight";

export const CBS_LANGUAGE_ID = "cbs";
export const CBS_THEME_ID = "cbs-dark";

interface CBSMacroMeta {
  name: string;
  aliases: string[];
  description: string;
  isBlock: boolean;
  isDeprecated: boolean;
  deprecatedMessage?: string;
  takesParams: boolean;
}

interface CBSMacroRegistry {
  macros: CBSMacroMeta[];
  byName: Map<string, CBSMacroMeta>;
  blockMacros: string[];
  deprecatedBlockMacros: string[];
  displayMacros: string[];
  knownMacros: string[];
  deprecatedMacros: string[];
}

const DISPLAY_MACRO_SET = new Set([
  "raw",
  "path",
  "img",
  "image",
  "video",
  "audio",
  "bgm",
  "bg",
  "emotion",
  "asset",
  "video-img",
  "source",
  "inlay",
  "inlayed",
  "inlayeddata",
  "comment",
]);

const LEGACY_DEPRECATED_MACROS = [
  "personality",
  "scenario",
  "main_prompt",
  "system_prompt",
  "ujb",
  "global_note",
  "system_note",
  "remaind",
  "pow",
];

const LEGACY_DEPRECATED_BLOCK_MACROS = ["#pure_display"];

const DEPRECATED_DECORATORS = ["end", "assistant", "user", "system"];

const WHEN_OPERATORS = [
  "and",
  "or",
  "is",
  "isnot",
  "not",
  "keep",
  "legacy",
  "var",
  "vis",
  "visnot",
  "toggle",
  "tis",
  "tisnot",
];

const CLOSING_BLOCK_TAGS = [
  "/",
  "/when",
  "/each",
  "/escape",
  "/puredisplay",
  "/if",
  "/if_pure",
  "/pure",
  "/func",
];

let registered = false;
let cachedRegistry: CBSMacroRegistry | null = null;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getMacroRegistry(): CBSMacroRegistry {
  if (cachedRegistry) {
    return cachedRegistry;
  }

  const macros: CBSMacroMeta[] = [];
  const byName = new Map<string, CBSMacroMeta>();
  const blockMacros = new Set<string>(["#func"]);
  const deprecatedBlockMacros = new Set<string>(LEGACY_DEPRECATED_BLOCK_MACROS);
  const displayMacros = new Set<string>(DISPLAY_MACRO_SET);
  const knownMacros = new Set<string>();
  const deprecatedMacros = new Set<string>(LEGACY_DEPRECATED_MACROS);

  registerCBS({
    ...defaultCBSRegisterArg,
    registerFunction: (arg) => {
      if (arg.internalOnly) {
        return;
      }

      const lowerName = arg.name.toLowerCase();
      const lowerAliases = arg.alias.map((a) => a.toLowerCase());
      const isBlock = lowerName.startsWith("#");
      const isDeprecated = Boolean(arg.deprecated);
      const takesParams = new RegExp(
        `\\{\\{${escapeRegex(lowerName)}::`,
        "i",
      ).test(arg.description);

      const meta: CBSMacroMeta = {
        name: arg.name,
        aliases: arg.alias,
        description: arg.description,
        isBlock,
        isDeprecated,
        deprecatedMessage: arg.deprecated?.message,
        takesParams,
      };

      macros.push(meta);

      const allNames = [lowerName, ...lowerAliases];
      for (const n of allNames) {
        byName.set(n, meta);
        if (n === "//" || n === "?" || n === ":else") {
          continue;
        }
        if (n.startsWith("#")) {
          if (isDeprecated) {
            deprecatedBlockMacros.add(n);
          } else {
            blockMacros.add(n);
          }
        } else if (isDeprecated) {
          deprecatedMacros.add(n);
        } else if (displayMacros.has(n)) {
          displayMacros.add(n);
        } else {
          knownMacros.add(n);
        }
      }
    },
  });

  cachedRegistry = {
    macros,
    byName,
    blockMacros: Array.from(blockMacros),
    deprecatedBlockMacros: Array.from(deprecatedBlockMacros),
    displayMacros: Array.from(displayMacros),
    knownMacros: Array.from(knownMacros),
    deprecatedMacros: Array.from(deprecatedMacros),
  };

  return cachedRegistry;
}

function createCBSTokenizer(
  registry: CBSMacroRegistry,
): monaco.languages.IMonarchLanguage {
  const decoratorRegex = new RegExp(
    `@@@?(?:${decorators.map(escapeRegex).join("|")})(?![a-zA-Z0-9_])`,
  );
  const deprecatedDecoratorRegex = new RegExp(
    `@@@?(?:${DEPRECATED_DECORATORS.map(escapeRegex).join("|")})(?![a-zA-Z0-9_])`,
  );

  return {
    ignoreCase: true,
    defaultToken: "",
    blockMacros: registry.blockMacros,
    deprecatedBlockMacros: registry.deprecatedBlockMacros,
    displayMacros: registry.displayMacros,
    knownMacros: registry.knownMacros,
    deprecatedMacros: registry.deprecatedMacros,
    whenOperators: WHEN_OPERATORS,

    tokenizer: {
      root: [
        // CBS comments: {{// ... }}
        [/\{\{\/\//, { token: "comment.cbs", bracket: "@open", next: "@cbsComment" }],

        // CBS macro start: {{
        [/\{\{/, { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" }],

        // Lorebook decorators: @@decorator / @@@decorator
        [decoratorRegex, "annotation.cbs"],
        [deprecatedDecoratorRegex, "invalid.deprecated.cbs"],

        // Deprecated angle-bracket placeholders
        [/<(?:char|user|bot)>/, "invalid.deprecated.cbs"],

        // Lightweight Markdown heading marker (never swallows {{...}})
        [/^#{1,6}(?=\s)/, "keyword.md"],
      ],

      cbsComment: [
        [/\}\}/, { token: "comment.cbs", bracket: "@close", next: "@pop" }],
        [/[^}\r\n]+/, "comment.cbs"],
        [/\}/, "comment.cbs"],
      ],

      cbsHead: [
        // Empty {{}}
        [/\}\}/, { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" }],

        // Closing block tag: {{/}}, {{/when}}, {{/each}}, ...
        [/\/[a-zA-Z0-9_-]*/, { token: "keyword.control.cbs", switchTo: "@cbsArgs" }],

        // Else branch: {{:else}}
        [/:else(?=\s|::|\}\})/, { token: "keyword.control.cbs", switchTo: "@cbsArgs" }],

        // Calculation shorthand: {{? ...}}
        [/\?(?=\s)/, { token: "operator.cbs", switchTo: "@cbsArgs" }],

        // #when block with operator highlighting
        [/#when(?=\s|::|\}\})/, { token: "keyword.control.cbs", switchTo: "@cbsWhenArgs" }],

        // #each / :each block with keep/as highlighting
        [/(?:#each|:each)(?=\s|::|\}\})/, { token: "keyword.control.cbs", switchTo: "@cbsEachArgs" }],

        // Other block macros: {{#...}}
        [
          /#[a-zA-Z0-9_-]+/,
          {
            cases: {
              "@deprecatedBlockMacros": {
                token: "invalid.deprecated.cbs",
                switchTo: "@cbsArgs",
              },
              "@blockMacros": {
                token: "keyword.control.cbs",
                switchTo: "@cbsArgs",
              },
              "@default": {
                token: "keyword.control.cbs",
                switchTo: "@cbsArgs",
              },
            },
          },
        ],

        // Standard / display / deprecated / custom macros
        [
          /[a-zA-Z_][a-zA-Z0-9_-]*/,
          {
            cases: {
              "@deprecatedMacros": {
                token: "invalid.deprecated.cbs",
                switchTo: "@cbsArgs",
              },
              "@displayMacros": {
                token: "type.cbs.display",
                switchTo: "@cbsArgs",
              },
              "@knownMacros": {
                token: "keyword.cbs",
                switchTo: "@cbsArgs",
              },
              "@default": {
                token: "variable.cbs",
                switchTo: "@cbsArgs",
              },
            },
          },
        ],

        // Nested macro immediately inside {{
        [/\{\{\/\//, { token: "comment.cbs", bracket: "@open", next: "@cbsComment" }],
        [/\{\{/, { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" }],

        // Whitespace or any fallback character moves to args
        [/\s+/, { token: "", switchTo: "@cbsArgs" }],
        [/./, { token: "string.cbs", switchTo: "@cbsArgs" }],
      ],

      cbsArgs: [
        [/\}\}/, { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" }],
        [/\{\{\/\//, { token: "comment.cbs", bracket: "@open", next: "@cbsComment" }],
        [/\{\{/, { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" }],
        [/::/, "delimiter.cbs"],
        [/[^:{}\r\n]+/, "string.cbs"],
        [/[:{}]/, "string.cbs"],
      ],

      cbsWhenArgs: [
        [/\}\}/, { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" }],
        [/\{\{\/\//, { token: "comment.cbs", bracket: "@open", next: "@cbsComment" }],
        [/\{\{/, { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" }],
        [/::/, "delimiter.cbs"],
        [/(?:>=|<=|>|<)(?=::|\s|\}\})/, "operator.cbs"],
        [
          /[a-zA-Z_][a-zA-Z0-9_-]*/,
          {
            cases: {
              "@whenOperators": "operator.cbs",
              "@default": "string.cbs",
            },
          },
        ],
        [/[^a-zA-Z_:{}\s<>\r\n]+/, "string.cbs"],
        [/./, "string.cbs"],
      ],

      cbsEachArgs: [
        [/\}\}/, { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" }],
        [/\{\{\/\//, { token: "comment.cbs", bracket: "@open", next: "@cbsComment" }],
        [/\{\{/, { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" }],
        [/::/, "delimiter.cbs"],
        [/\b(?:keep|as)\b/, "operator.cbs"],
        [/[^:{}\s\r\n]+/, "string.cbs"],
        [/./, "string.cbs"],
      ],
    },
  };
}

function registerCBSTheme() {
  monaco.editor.defineTheme(CBS_THEME_ID, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "delimiter.curly.cbs", foreground: "FFD700" },
      { token: "delimiter.cbs", foreground: "9E9E9E" },
      { token: "keyword.control.cbs", foreground: "C586C0" },
      { token: "keyword.cbs", foreground: "569CD6" },
      { token: "type.cbs.display", foreground: "4EC9B0" },
      { token: "operator.cbs", foreground: "DCDCAA" },
      { token: "string.cbs", foreground: "CE9178" },
      { token: "variable.cbs", foreground: "9CDCFE" },
      { token: "comment.cbs", foreground: "6A9955", fontStyle: "italic" },
      { token: "annotation.cbs", foreground: "DCDCAA" },
      { token: "invalid.deprecated.cbs", foreground: "F44747" },
      { token: "keyword.md", foreground: "569CD6", fontStyle: "bold" },
    ],
    colors: {},
  });
}

function buildMacroCompletionInsertText(
  meta: CBSMacroMeta,
  hasClosingBraces: boolean,
): { insertText: string; isSnippet: boolean } {
  const lower = meta.name.toLowerCase();
  if (lower === "#when") {
    return {
      insertText: hasClosingBraces
        ? "#when::${1:condition}"
        : "#when::${1:condition}}}$0{{/when}}",
      isSnippet: true,
    };
  }
  if (lower === "#each") {
    return {
      insertText: hasClosingBraces
        ? "#each ${1:array} as ${2:item}"
        : "#each ${1:array} as ${2:item}}}$0{{/each}}",
      isSnippet: true,
    };
  }
  if (meta.isBlock) {
    const closeTag = lower.slice(1);
    return {
      insertText: hasClosingBraces
        ? meta.name
        : `${meta.name}}}$0{{/${closeTag}}}`,
      isSnippet: !hasClosingBraces,
    };
  }
  if (meta.takesParams) {
    return {
      insertText: `${meta.name}::`,
      isSnippet: false,
    };
  }
  return {
    insertText: meta.name,
    isSnippet: false,
  };
}

export function registerCBSMonaco() {
  if (registered) {
    return;
  }
  registered = true;

  const registry = getMacroRegistry();

  monaco.languages.register({
    id: CBS_LANGUAGE_ID,
    aliases: ["CBS", "Curly Braced Syntax"],
    extensions: [".cbs"],
  });

  monaco.languages.setLanguageConfiguration(CBS_LANGUAGE_ID, {
    brackets: [
      ["{{", "}}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "{{", close: "}}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ],
    surroundingPairs: [
      { open: "{{", close: "}}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ],
    folding: {
      markers: {
        start:
          /\{\{#(?:when|if|if_pure|each|pure|puredisplay|pure_display|escape|func)\b/i,
        end: /\{\{\/(?:when|if|if_pure|each|pure|puredisplay|pure_display|escape|func)?\}\}/i,
      },
    },
    wordPattern: /[#/:@a-zA-Z0-9_-]+/,
  });

  monaco.languages.setMonarchTokensProvider(
    CBS_LANGUAGE_ID,
    createCBSTokenizer(registry),
  );

  registerCBSTheme();

  monaco.languages.registerCompletionItemProvider(CBS_LANGUAGE_ID, {
    triggerCharacters: ["{", "#", "/", ":", "@"],
    provideCompletionItems(model, position) {
      const lineContent = model.getLineContent(position.lineNumber);
      const linePrefix = lineContent.slice(0, position.column - 1);
      const lineSuffix = lineContent.slice(position.column - 1);
      const hasClosingBraces = lineSuffix.startsWith("}}");

      // 1. #when operator completion: {{#when::...::
      const whenOpMatch = linePrefix.match(
        /\{\{#when(?:::[^}]*)*::([a-zA-Z0-9_]*)$/i,
      );
      if (whenOpMatch) {
        const range = new monaco.Range(
          position.lineNumber,
          position.column - whenOpMatch[1].length,
          position.lineNumber,
          position.column,
        );
        return {
          suggestions: WHEN_OPERATORS.map((op) => ({
            label: op,
            kind: monaco.languages.CompletionItemKind.Operator,
            insertText: op,
            detail: "#when operator",
            range,
          })),
        };
      }

      // 2. Closing block tag completion: {{/
      const closeMatch = linePrefix.match(/\{\{(\/[a-zA-Z0-9_-]*)$/);
      if (closeMatch) {
        const range = new monaco.Range(
          position.lineNumber,
          position.column - closeMatch[1].length,
          position.lineNumber,
          position.column,
        );
        return {
          suggestions: CLOSING_BLOCK_TAGS.map((tag) => ({
            label: tag,
            kind: monaco.languages.CompletionItemKind.Keyword,
            insertText: tag,
            detail: "CBS closing block",
            range,
          })),
        };
      }

      // 3. Macro name completion: {{...
      const macroMatch = linePrefix.match(/\{\{([#/:]?[a-zA-Z0-9_-]*)$/);
      if (macroMatch) {
        const range = new monaco.Range(
          position.lineNumber,
          position.column - macroMatch[1].length,
          position.lineNumber,
          position.column,
        );
        const suggestions: monaco.languages.CompletionItem[] = [];

        for (const meta of registry.macros) {
          if (meta.isDeprecated || meta.name === "//" || meta.name === "?") {
            continue;
          }
          const { insertText, isSnippet } = buildMacroCompletionInsertText(
            meta,
            hasClosingBraces,
          );
          suggestions.push({
            label: meta.name,
            kind: meta.isBlock
              ? monaco.languages.CompletionItemKind.Keyword
              : DISPLAY_MACRO_SET.has(meta.name.toLowerCase())
                ? monaco.languages.CompletionItemKind.Property
                : monaco.languages.CompletionItemKind.Function,
            insertText,
            insertTextRules: isSnippet
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
            detail: meta.aliases.length
              ? `Aliases: ${meta.aliases.join(", ")}`
              : "CBS macro",
            documentation: meta.description,
            range,
          });
        }

        return { suggestions };
      }

      // 4. Lorebook decorator completion: @@... / @@@...
      const decoratorMatch = linePrefix.match(/@@@?([a-zA-Z0-9_]*)$/);
      if (decoratorMatch) {
        const range = new monaco.Range(
          position.lineNumber,
          position.column - decoratorMatch[1].length,
          position.lineNumber,
          position.column,
        );
        return {
          suggestions: decorators.map((decorator) => ({
            label: decorator,
            kind: monaco.languages.CompletionItemKind.Property,
            insertText: decorator,
            detail: "Lorebook decorator",
            range,
          })),
        };
      }

      return { suggestions: [] };
    },
  });

  monaco.languages.registerHoverProvider(CBS_LANGUAGE_ID, {
    provideHover(model, position) {
      const lineContent = model.getLineContent(position.lineNumber);
      const word = model.getWordAtPosition(position);
      if (!word) {
        return null;
      }

      const beforeWord = lineContent.slice(0, word.startColumn - 1);
      if (!beforeWord.endsWith("{{")) {
        return null;
      }

      const meta = registry.byName.get(word.word.toLowerCase());
      if (!meta) {
        return null;
      }

      const contents: monaco.IMarkdownString[] = [
        { value: `**\`{{${meta.name}}}\`**` },
      ];
      if (meta.isDeprecated && meta.deprecatedMessage) {
        contents.push({ value: `*Deprecated*: ${meta.deprecatedMessage}` });
      }
      if (meta.description) {
        contents.push({ value: meta.description });
      }

      return {
        range: new monaco.Range(
          position.lineNumber,
          word.startColumn,
          position.lineNumber,
          word.endColumn,
        ),
        contents,
      };
    },
  });
}
