import * as monaco from "monaco-editor";
import { defaultCBSRegisterArg, registerCBS } from "@risuai/cbs";
import { decorators } from "src/ts/gui/highlight";

export const CBS_LANGUAGE_ID = "cbs";
export const CBS_THEME_ID = "cbs-dark";

interface CBSMacroMeta {
  name: string;
  aliases: string[];
  description: string;
  usage: string;
  isBlock: boolean;
  isDeprecated: boolean;
  deprecatedMessage?: string;
  takesParams: boolean;
}

interface CBSMacroRegistry {
  macros: CBSMacroMeta[];
  byName: Map<string, CBSMacroMeta>;
  blockMacros: string[];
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

const EXTRA_BLOCK_MACROS = [
  "#if",
  "#if_pure",
  "#when",
  "#each",
  "#pure",
  "#puredisplay",
  "#pure_display",
  "#escape",
  "#func",
];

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
  "/pure_display",
  "/func",
];

const HTML_EMPTY_TAGS = [
  "area",
  "base",
  "basefont",
  "br",
  "col",
  "frame",
  "hr",
  "img",
  "input",
  "isindex",
  "link",
  "meta",
  "param",
];

const BLOCK_OPEN_REGEX =
  /^\s*(#(?:when|if|if_pure|each|escape|puredisplay|pure|pure_display|func)|:each)(?=[\s:}]|$)/i;
const BLOCK_ELSE_REGEX = /^\s*(:else)(?=[\s:}]|$)/i;
const BLOCK_CLOSE_REGEX = /^\s*\/([a-zA-Z0-9_-]*)\s*\}\}/i;

interface OffsetSpan {
  start: number;
  end: number;
}

export interface CBSBlockPair {
  kind: string;
  open: OffsetSpan;
  elses: OffsetSpan[];
  close: OffsetSpan;
}

export interface ParsedCBSBlocks {
  blocks: CBSBlockPair[];
  comments: OffsetSpan[];
}

function normalizeBlockKind(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === ":each") {
    return "each";
  }
  return lower.startsWith("#") ? lower.slice(1) : lower;
}

function findMatchingCloseBraces(text: string, openBraceIndex: number): number {
  let depth = 0;
  let i = openBraceIndex;
  while (i < text.length - 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "{" && next === "{") {
      depth++;
      i += 2;
      continue;
    }
    if (ch === "}" && next === "}") {
      depth--;
      i += 2;
      if (depth === 0) {
        return i;
      }
      continue;
    }
    i++;
  }
  return -1;
}

export function parseCBSBlocks(text: string): ParsedCBSBlocks {
  const blocks: CBSBlockPair[] = [];
  const comments: OffsetSpan[] = [];
  const stack: Array<{
    kind: string;
    open: OffsetSpan;
    elses: OffsetSpan[];
  }> = [];

  let i = 0;
  while (i < text.length - 1) {
    if (text[i] !== "{" || text[i + 1] !== "{") {
      i++;
      continue;
    }

    // CBS comment: {{// ... }}
    if (text[i + 2] === "/" && text[i + 3] === "/") {
      const closeEnd = findMatchingCloseBraces(text, i);
      const end = closeEnd === -1 ? text.length : closeEnd;
      comments.push({ start: i, end });
      i = end;
      continue;
    }

    const head = text.slice(i + 2, i + 48);

    // Block open: {{#when...}}, {{#if...}}, {{#each...}}, ...
    const openMatch = head.match(BLOCK_OPEN_REGEX);
    if (openMatch) {
      const closeEnd = findMatchingCloseBraces(text, i);
      if (closeEnd === -1) {
        i += 2;
        continue;
      }
      stack.push({
        kind: normalizeBlockKind(openMatch[1]),
        open: { start: i, end: closeEnd },
        elses: [],
      });
      i = closeEnd;
      continue;
    }

    // Else branch: {{:else}}
    const elseMatch = head.match(BLOCK_ELSE_REGEX);
    if (elseMatch) {
      const closeEnd = findMatchingCloseBraces(text, i);
      if (closeEnd !== -1 && stack.length > 0) {
        stack[stack.length - 1].elses.push({ start: i, end: closeEnd });
        i = closeEnd;
        continue;
      }
    }

    // Block close: {{/}}, {{/when}}, {{/if}}, ...
    const closeMatch = head.match(BLOCK_CLOSE_REGEX);
    if (closeMatch) {
      const closeEnd = i + 2 + closeMatch[0].length;
      const closeKind = closeMatch[1].toLowerCase();

      if (stack.length > 0) {
        let matchIdx = -1;
        if (closeKind === "") {
          matchIdx = stack.length - 1;
        } else {
          for (let s = stack.length - 1; s >= 0; s--) {
            if (stack[s].kind === closeKind) {
              matchIdx = s;
              break;
            }
          }
        }

        if (matchIdx !== -1) {
          const opened = stack[matchIdx];
          stack.length = matchIdx;
          blocks.push({
            kind: opened.kind,
            open: opened.open,
            elses: opened.elses,
            close: { start: i, end: closeEnd },
          });
        }
      }

      i = closeEnd;
      continue;
    }

    i += 2;
  }

  return { blocks, comments };
}

let registered = false;
let cachedRegistry: CBSMacroRegistry | null = null;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractUsage(name: string, description: string): string {
  const match = description.match(/Usage::\s*([^\r\n]+)/i);
  if (match) {
    return match[1].trim();
  }
  return `{{${name}}}`;
}

function formatMacroDocumentation(meta: CBSMacroMeta): monaco.IMarkdownString {
  const parts: string[] = [];
  if (meta.usage) {
    parts.push(`**Usage:** \`${meta.usage}\``);
  }
  const cleanDescription = meta.description
    .replace(/\n*Usage::\s*[^\r\n]+/i, "")
    .trim();
  if (cleanDescription) {
    parts.push(cleanDescription);
  }
  if (meta.aliases.length > 0) {
    parts.push(`*Aliases:* ${meta.aliases.map((a) => `\`${a}\``).join(", ")}`);
  }
  if (meta.isDeprecated && meta.deprecatedMessage) {
    parts.push(`*Deprecated:* ${meta.deprecatedMessage}`);
  }
  return {
    value: parts.join("\n\n"),
    isTrusted: false,
  };
}

function getMacroRegistry(): CBSMacroRegistry {
  if (cachedRegistry) {
    return cachedRegistry;
  }

  const macros: CBSMacroMeta[] = [];
  const byName = new Map<string, CBSMacroMeta>();
  const blockMacros = new Set<string>(EXTRA_BLOCK_MACROS);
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
        usage: extractUsage(arg.name, arg.description),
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
          blockMacros.add(n);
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
    displayMacros: Array.from(displayMacros),
    knownMacros: Array.from(knownMacros),
    deprecatedMacros: Array.from(deprecatedMacros),
  };

  return cachedRegistry;
}

export function createCBSTokenizer(
  registry: CBSMacroRegistry = getMacroRegistry(),
): monaco.languages.IMonarchLanguage {
  // Note: Monarch's compileRegExp treats "@@" as a literal "@",
  // so "@@@@(?:@@)?" matches literal "@@" or "@@@".
  const decoratorRegex = new RegExp(
    `@@@@(?:@@)?(?:${decorators.map(escapeRegex).join("|")})(?![a-zA-Z0-9_])`,
  );
  const deprecatedDecoratorRegex = new RegExp(
    `@@@@(?:@@)?(?:${DEPRECATED_DECORATORS.map(escapeRegex).join("|")})(?![a-zA-Z0-9_])`,
  );

  return {
    ignoreCase: true,
    defaultToken: "",
    tokenPostfix: "",

    control: /[\\`*_\[\]{}()#+\-\.!]/,
    escapes: /\\(?:@control)/,
    empty: HTML_EMPTY_TAGS,

    blockMacros: registry.blockMacros,
    displayMacros: registry.displayMacros,
    knownMacros: registry.knownMacros,
    deprecatedMacros: registry.deprecatedMacros,
    whenOperators: WHEN_OPERATORS,

    tokenizer: {
      root: [
        // CBS syntax always takes highest priority
        { include: "@cbs" },

        // Markdown tables
        [/^\s*\|/, "@rematch", "@table_header"],

        // Markdown headings (supports inline CBS inside headings)
        [
          /^(\s{0,3})(#+)(?=\s|$)/,
          ["white", { token: "keyword.md", next: "@mdHeading" }],
        ],

        // Setext headings (=== / ---)
        [/^\s*(=+|\-+)\s*$/, "keyword.md"],

        // Horizontal rules (***)
        [/^\s*((\*[ ]?)+)\s*$/, "meta.separator.md"],

        // Blockquotes
        [/^\s*>+/, "comment.md"],

        // Lists (*, -, +, :, 1.)
        [/^\s*([\*\-+:]|\d+\.)\s/, "keyword.md"],

        // Fenced code blocks (~~~)
        [
          /^\s*~~~\s*((?:\w|[\/\-#])+)?\s*$/,
          { token: "string.md", next: "@codeblock" },
        ],

        // GitHub-style fenced code blocks with language
        [
          /^\s*```\s*((?:\w|[\/\-#])+).*$/,
          { token: "string.md", next: "@codeblockgh", nextEmbedded: "$1" },
        ],

        // GitHub-style fenced code blocks without language
        [/^\s*```\s*$/, { token: "string.md", next: "@codeblock" }],

        // Inline Markdown + HTML + CBS
        { include: "@linecontent" },
      ],

      cbs: [
        // CBS comments: {{// ... }}
        [
          /\{\{\/\//,
          { token: "comment.cbs", bracket: "@open", next: "@cbsComment" },
        ],

        // CBS macro start: {{
        [
          /\{\{/,
          { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" },
        ],

        // Lorebook decorators: @@decorator / @@@decorator
        [decoratorRegex, "annotation.cbs"],
        [deprecatedDecoratorRegex, "invalid.deprecated.cbs"],

        // Deprecated angle-bracket placeholders
        [/<(?:char|user|bot)>/, "invalid.deprecated.cbs"],
      ],

      cbsComment: [
        [/\}\}/, { token: "comment.cbs", bracket: "@close", next: "@pop" }],
        [/[^}\r\n]+/, "comment.cbs"],
        [/\}/, "comment.cbs"],
      ],

      cbsHead: [
        // Empty {{}}
        [
          /\}\}/,
          { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" },
        ],

        // Allow optional whitespace before macro name
        [/\s+/, ""],

        // Closing block tag: {{/}}, {{/when}}, {{/if}}, {{/each}}, ...
        [
          /\/[a-zA-Z0-9_-]*/,
          { token: "keyword.control.cbs", switchTo: "@cbsArgs" },
        ],

        // Else branch: {{:else}}
        [
          /:else(?=\s|::|\}\})/,
          { token: "keyword.control.cbs", switchTo: "@cbsArgs" },
        ],

        // Calculation shorthand: {{? ...}}
        [/\?/, { token: "keyword.control.cbs", switchTo: "@cbsCalcExpr" }],

        // calc macro with math/comparison expression highlighting
        [/calc(?=\s|::|\}\})/, { token: "keyword.cbs", switchTo: "@cbsCalcExpr" }],

        // #when block with operator highlighting
        [
          /#when(?=\s|::|\}\})/,
          { token: "keyword.control.cbs", switchTo: "@cbsWhenArgs" },
        ],

        // #each / :each block with keep/as highlighting
        [
          /(?:#each|:each)(?=\s|::|\}\})/,
          { token: "keyword.control.cbs", switchTo: "@cbsEachArgs" },
        ],

        // Block macros: {{#if}}, {{#if_pure}}, {{#pure}}, {{#puredisplay}}, {{#escape}}, {{#func}}, ...
        [
          /#[a-zA-Z0-9_-]+/,
          {
            cases: {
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
        [
          /\{\{\/\//,
          { token: "comment.cbs", bracket: "@open", next: "@cbsComment" },
        ],
        [
          /\{\{/,
          { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" },
        ],

        // Fallback character moves to args
        [/./, { token: "string.cbs", switchTo: "@cbsArgs" }],
      ],

      cbsArgs: [
        [
          /\}\}/,
          { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" },
        ],
        [
          /\{\{\/\//,
          { token: "comment.cbs", bracket: "@open", next: "@cbsComment" },
        ],
        [
          /\{\{/,
          { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" },
        ],
        [/::/, "delimiter.cbs"],
        [/[^:{}\r\n]+/, "string.cbs"],
        [/[:{}]/, "string.cbs"],
      ],

      cbsWhenArgs: [
        [
          /\}\}/,
          { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" },
        ],
        [
          /\{\{\/\//,
          { token: "comment.cbs", bracket: "@open", next: "@cbsComment" },
        ],
        [
          /\{\{/,
          { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" },
        ],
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
        [
          /\}\}/,
          { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" },
        ],
        [
          /\{\{\/\//,
          { token: "comment.cbs", bracket: "@open", next: "@cbsComment" },
        ],
        [
          /\{\{/,
          { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" },
        ],
        [/::/, "delimiter.cbs"],
        [/\b(?:keep|as)\b/, "operator.cbs"],
        [/[^:{}\s\r\n]+/, "string.cbs"],
        [/./, "string.cbs"],
      ],

      cbsCalcExpr: [
        [
          /\}\}/,
          { token: "delimiter.curly.cbs", bracket: "@close", next: "@pop" },
        ],
        [
          /\{\{\/\//,
          { token: "comment.cbs", bracket: "@open", next: "@cbsComment" },
        ],
        [
          /\{\{/,
          { token: "delimiter.curly.cbs", bracket: "@open", next: "@cbsHead" },
        ],
        [/::/, "delimiter.cbs"],
        [/\d+(?:\.\d+)?/, "number.cbs"],
        [/<=|>=|==|!=|&&|\|\||[<>+\-*\/%^!]/, "operator.cbs"],
        [/[()]/, "delimiter.parenthesis.cbs"],
        [/[a-zA-Z_][a-zA-Z0-9_-]*/, "variable.cbs"],
        [/\s+/, ""],
        [/./, "string.cbs"],
      ],

      mdHeading: [
        [/^/, "@rematch", "@pop"],
        { include: "@cbs" },
        [/[^{}@<\r\n]+/, "keyword.md"],
        [/[{}@<]/, "keyword.md"],
      ],

      mdStrong: [
        [/^/, "@rematch", "@pop"],
        [/\*\*/, { token: "strong.md", next: "@pop" }],
        { include: "@cbs" },
        [/[^*{}@<\r\n]+/, "strong.md"],
        [/[*{}@<]/, "strong.md"],
      ],

      table_header: [
        { include: "@table_common" },
        { include: "@cbs" },
        [/[^|{}@<\r\n]+/, "keyword.table.header.md"],
        [/[{}@<]/, "keyword.table.header.md"],
      ],

      table_body: [{ include: "@table_common" }, { include: "@linecontent" }],

      table_common: [
        [/\s*[\-:]+\s*/, { token: "keyword.md", switchTo: "table_body" }],
        [/^\s*\|/, "keyword.table.left.md"],
        [/^\s*[^\|]/, "@rematch", "@pop"],
        [/^\s*$/, "@rematch", "@pop"],
        [
          /\|/,
          {
            cases: {
              "@eos": "keyword.table.right.md",
              "@default": "keyword.table.middle.md",
            },
          },
        ],
      ],

      codeblock: [
        [/^\s*~~~\s*$/, { token: "string.md", next: "@pop" }],
        [/^\s*```\s*$/, { token: "string.md", next: "@pop" }],
        { include: "@cbs" },
        [/[^{}@<\r\n]+/, "variable.source.md"],
        [/[{}@<]/, "variable.source.md"],
      ],

      codeblockgh: [
        [/```\s*$/, { token: "string.md", next: "@pop", nextEmbedded: "@pop" }],
        [/[^`]+/, "variable.source.md"],
      ],

      linecontent: [
        { include: "@cbs" },

        // Escapes
        [/&\w+;/, "string.escape.md"],
        [/@escapes/, "escape.md"],

        // Bold (supports inline CBS inside **...**)
        [/\*\*(?=[^\r\n]+\*\*)/, { token: "strong.md", next: "@mdStrong" }],
        [/\b__(?:(?!\{\{)[^\\_\r\n]|@escapes|_(?!_))+\__\b/, "strong.md"],

        // Emphasis
        [/\b_(?:(?!\{\{)[^_\r\n])+_\b/, "emphasis.md"],
        [/\*(?:(?!\{\{)[^\\*\r\n]|@escapes)+\*/, "emphasis.md"],

        // Inline code
        [/`(?:(?!\{\{)[^\\`\r\n]|@escapes)+`/, "variable.md"],

        // Links & images
        [
          /(!?\[)((?:(?!\{\{)[^\]\\\r\n]|@escapes)*)(\]\([^\)\r\n]+\))/,
          ["string.link.md", "", "string.link.md"],
        ],
        [
          /(!?\[)((?:(?!\{\{)[^\]\\\r\n]|@escapes)*)(\])/,
          "string.link.md",
        ],

        // HTML / XML tags
        { include: "@html" },
      ],

      html: [
        [/<(\w+)\/>/, "tag.md"],
        [
          /<(\w+)(\-|\w)*/,
          {
            cases: {
              "@empty": { token: "tag.md", next: "@tag.$1" },
              "@default": { token: "tag.md", next: "@tag.$1" },
            },
          },
        ],
        [/<\/(\w+)(\-|\w)*\s*>/, { token: "tag.md" }],
        [/<!--/, "comment.md", "@comment"],
      ],

      comment: [
        [/[^<\-]+/, "comment.content.md"],
        [/-->/, "comment.md", "@pop"],
        [/<!--/, "comment.content.invalid.md"],
        [/[<\-]/, "comment.content.md"],
      ],

      tag: [
        { include: "@cbs" },
        [/[ \t\r\n]+/, "white"],
        [
          /(type)(\s*=\s*)(")([^"]+)(")/,
          [
            "attribute.name.html",
            "delimiter.html",
            "string.html",
            { token: "string.html", switchTo: "@tag.$S2.$4" },
            "string.html",
          ],
        ],
        [
          /(type)(\s*=\s*)(')([^']+)(')/,
          [
            "attribute.name.html",
            "delimiter.html",
            "string.html",
            { token: "string.html", switchTo: "@tag.$S2.$4" },
            "string.html",
          ],
        ],
        [
          /(\w+)(\s*=\s*)("[^"]*"|'[^']*')/,
          ["attribute.name.html", "delimiter.html", "string.html"],
        ],
        [/\w+/, "attribute.name.html"],
        [/\/>/, "tag.md", "@pop"],
        [
          />/,
          {
            cases: {
              "$S2==style": {
                token: "tag.md",
                switchTo: "embeddedStyle",
                nextEmbedded: "text/css",
              },
              "$S2==script": {
                cases: {
                  $S3: {
                    token: "tag.md",
                    switchTo: "embeddedScript",
                    nextEmbedded: "$S3",
                  },
                  "@default": {
                    token: "tag.md",
                    switchTo: "embeddedScript",
                    nextEmbedded: "text/javascript",
                  },
                },
              },
              "@default": { token: "tag.md", next: "@pop" },
            },
          },
        ],
      ],

      embeddedStyle: [
        [/[^<]+/, ""],
        [
          /<\/style\s*>/,
          { token: "@rematch", next: "@pop", nextEmbedded: "@pop" },
        ],
        [/</, ""],
      ],

      embeddedScript: [
        [/[^<]+/, ""],
        [
          /<\/script\s*>/,
          { token: "@rematch", next: "@pop", nextEmbedded: "@pop" },
        ],
        [/</, ""],
      ],
    },
  };
}

function registerCBSTheme() {
  monaco.editor.defineTheme(CBS_THEME_ID, {
    base: "vs-dark",
    inherit: true,
    rules: [
      // CBS tokens
      { token: "delimiter.curly.cbs", foreground: "FFD700" },
      { token: "delimiter.parenthesis.cbs", foreground: "DA70D6" },
      { token: "delimiter.cbs", foreground: "9E9E9E" },
      { token: "keyword.control.cbs", foreground: "C586C0" },
      { token: "keyword.cbs", foreground: "569CD6" },
      { token: "type.cbs.display", foreground: "4EC9B0" },
      { token: "operator.cbs", foreground: "DCDCAA" },
      { token: "number.cbs", foreground: "B5CEA8" },
      { token: "string.cbs", foreground: "CE9178" },
      { token: "variable.cbs", foreground: "9CDCFE" },
      { token: "comment.cbs", foreground: "6A9955", fontStyle: "italic" },
      { token: "annotation.cbs", foreground: "DCDCAA" },
      { token: "invalid.deprecated.cbs", foreground: "F44747" },

      // Markdown & HTML tokens
      { token: "keyword.md", foreground: "569CD6", fontStyle: "bold" },
      { token: "keyword.table.header.md", foreground: "569CD6", fontStyle: "bold" },
      { token: "keyword.table.left.md", foreground: "569CD6" },
      { token: "keyword.table.middle.md", foreground: "569CD6" },
      { token: "keyword.table.right.md", foreground: "569CD6" },
      { token: "strong.md", foreground: "569CD6", fontStyle: "bold" },
      { token: "emphasis.md", fontStyle: "italic" },
      { token: "comment.md", foreground: "6A9955" },
      { token: "comment.content.md", foreground: "6A9955" },
      { token: "string.md", foreground: "CE9178" },
      { token: "string.link.md", foreground: "CE9178" },
      { token: "variable.md", foreground: "CE9178" },
      { token: "variable.source.md", foreground: "CE9178" },
      { token: "meta.separator.md", foreground: "808080" },
      { token: "tag.md", foreground: "569CD6" },
      { token: "attribute.name.html", foreground: "9CDCFE" },
      { token: "string.html", foreground: "CE9178" },
    ],
    colors: {},
  });
}

function buildMacroCompletionInsertText(
  meta: CBSMacroMeta,
  hasClosingBraces: boolean,
): { insertText: string; isSnippet: boolean } {
  const lower = meta.name.toLowerCase();
  if (lower === "?") {
    return {
      insertText: "? ",
      isSnippet: false,
    };
  }
  if (lower === "#when") {
    return {
      insertText: hasClosingBraces
        ? "#when::${1:condition}"
        : "#when::${1:condition}}}$0{{/when}}",
      isSnippet: true,
    };
  }
  if (lower === "#if" || lower === "#if_pure") {
    const closeTag = lower.slice(1);
    return {
      insertText: hasClosingBraces
        ? `${meta.name} \${1:condition}`
        : `${meta.name} \${1:condition}}}$0{{/${closeTag}}}`,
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
    aliases: ["Markdown + CBS", "CBS", "Curly Braced Syntax"],
    extensions: [".cbs"],
  });

  monaco.languages.setLanguageConfiguration(CBS_LANGUAGE_ID, {
    comments: {
      blockComment: ["<!--", "-->"],
    },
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
      { open: "<", close: ">", notIn: ["string"] },
    ],
    surroundingPairs: [
      { open: "{{", close: "}}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
      { open: "`", close: "`" },
    ],
    wordPattern: /[#/:@?a-zA-Z0-9_-]+/,
  });

  monaco.languages.setMonarchTokensProvider(
    CBS_LANGUAGE_ID,
    createCBSTokenizer(registry),
  );

  registerCBSTheme();

  monaco.languages.registerCompletionItemProvider(CBS_LANGUAGE_ID, {
    triggerCharacters: ["{", "#", "/", ":", "@", "?"],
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
      const macroMatch = linePrefix.match(/\{\{([#/:?]?[a-zA-Z0-9_-]*)$/);
      if (macroMatch) {
        const range = new monaco.Range(
          position.lineNumber,
          position.column - macroMatch[1].length,
          position.lineNumber,
          position.column,
        );
        const suggestions: monaco.languages.CompletionItem[] = [];

        for (const meta of registry.macros) {
          if (meta.name === "//") {
            continue;
          }
          if (meta.isDeprecated && !meta.isBlock) {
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
            tags: meta.isDeprecated
              ? [monaco.languages.CompletionItemTag.Deprecated]
              : undefined,
            detail: meta.usage,
            documentation: formatMacroDocumentation(meta),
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

      return {
        range: new monaco.Range(
          position.lineNumber,
          word.startColumn,
          position.lineNumber,
          word.endColumn,
        ),
        contents: [
          { value: `**\`{{${meta.name}}}\`**` },
          formatMacroDocumentation(meta),
        ],
      };
    },
  });

  monaco.languages.registerSignatureHelpProvider(CBS_LANGUAGE_ID, {
    signatureHelpTriggerCharacters: [":", " "],
    signatureHelpRetriggerCharacters: [":"],
    provideSignatureHelp(model, position) {
      const linePrefix = model
        .getLineContent(position.lineNumber)
        .slice(0, position.column - 1);

      // Find the innermost unclosed {{ before cursor on this line
      let depth = 0;
      let openIdx = -1;
      for (let i = linePrefix.length - 2; i >= 0; i--) {
        if (linePrefix[i] === "}" && linePrefix[i + 1] === "}") {
          depth++;
          i--;
        } else if (linePrefix[i] === "{" && linePrefix[i + 1] === "{") {
          if (depth === 0) {
            openIdx = i;
            break;
          }
          depth--;
          i--;
        }
      }

      if (openIdx === -1) {
        return null;
      }

      const inside = linePrefix.slice(openIdx + 2);
      const nameMatch = inside.match(/^\s*([#/:]?[a-zA-Z0-9_-]+)(::|\s)/);
      if (!nameMatch) {
        return null;
      }

      const meta = registry.byName.get(nameMatch[1].toLowerCase());
      if (!meta) {
        return null;
      }

      // Count top-level "::" separators inside the current macro call to highlight active parameter
      let paramIndex = 0;
      let nested = 0;
      const argsPart = inside.slice(nameMatch[0].length);
      for (let i = 0; i < argsPart.length - 1; i++) {
        if (argsPart[i] === "{" && argsPart[i + 1] === "{") {
          nested++;
          i++;
        } else if (argsPart[i] === "}" && argsPart[i + 1] === "}") {
          if (nested > 0) nested--;
          i++;
        } else if (nested === 0 && argsPart[i] === ":" && argsPart[i + 1] === ":") {
          paramIndex++;
          i++;
        }
      }

      const firstUsage = meta.usage.split(/\s+or\s+/i)[0].trim();
      const usagePartsMatch = firstUsage.match(/^\{\{([^}]+)\}\}/);
      const parameters: monaco.languages.ParameterInformation[] = [];
      if (usagePartsMatch) {
        const segments = usagePartsMatch[1].split("::").slice(1);
        for (const seg of segments) {
          parameters.push({ label: seg.trim() });
        }
      }

      return {
        value: {
          signatures: [
            {
              label: meta.usage,
              documentation: formatMacroDocumentation(meta),
              parameters,
            },
          ],
          activeSignature: 0,
          activeParameter:
            parameters.length > 0
              ? Math.min(paramIndex, parameters.length - 1)
              : 0,
        },
        dispose() {},
      };
    },
  });

  monaco.languages.registerFoldingRangeProvider(CBS_LANGUAGE_ID, {
    provideFoldingRanges(model) {
      const text = model.getValue();
      const { blocks, comments } = parseCBSBlocks(text);
      const ranges: monaco.languages.FoldingRange[] = [];

      for (const block of blocks) {
        const openLine = model.getPositionAt(block.open.start).lineNumber;
        const closeLine = model.getPositionAt(block.close.start).lineNumber;

        if (block.elses.length > 0) {
          let sectionStart = openLine;
          for (const elseSpan of block.elses) {
            const elseLine = model.getPositionAt(elseSpan.start).lineNumber;
            if (elseLine > sectionStart + 1) {
              ranges.push({
                start: sectionStart,
                end: elseLine - 1,
                kind: monaco.languages.FoldingRangeKind.Region,
              });
            }
            sectionStart = elseLine;
          }
          if (closeLine > sectionStart + 1) {
            ranges.push({
              start: sectionStart,
              end: closeLine - 1,
              kind: monaco.languages.FoldingRangeKind.Region,
            });
          }
        } else if (closeLine > openLine + 1) {
          ranges.push({
            start: openLine,
            end: closeLine - 1,
            kind: monaco.languages.FoldingRangeKind.Region,
          });
        }
      }

      for (const comment of comments) {
        const startLine = model.getPositionAt(comment.start).lineNumber;
        const endLine = model.getPositionAt(comment.end).lineNumber;
        if (endLine > startLine) {
          ranges.push({
            start: startLine,
            end: endLine,
            kind: monaco.languages.FoldingRangeKind.Comment,
          });
        }
      }

      // Also fold Markdown fenced code blocks (``` / ~~~)
      const lineCount = model.getLineCount();
      let fenceStart = -1;
      let fenceChar = "";
      for (let line = 1; line <= lineCount; line++) {
        const content = model.getLineContent(line);
        const fenceMatch = content.match(/^\s*(`{3,}|~{3,})/);
        if (!fenceMatch) {
          continue;
        }
        const markerChar = fenceMatch[1][0];
        if (fenceStart === -1) {
          fenceStart = line;
          fenceChar = markerChar;
        } else if (markerChar === fenceChar) {
          if (line > fenceStart) {
            ranges.push({
              start: fenceStart,
              end: line,
              kind: monaco.languages.FoldingRangeKind.Region,
            });
          }
          fenceStart = -1;
          fenceChar = "";
        }
      }

      return ranges;
    },
  });

  monaco.languages.registerDocumentHighlightProvider(CBS_LANGUAGE_ID, {
    provideDocumentHighlights(model, position) {
      const offset = model.getOffsetAt(position);
      const { blocks } = parseCBSBlocks(model.getValue());

      const inSpan = (span: OffsetSpan) =>
        offset >= span.start && offset <= span.end;

      let matched: CBSBlockPair | null = null;
      for (const block of blocks) {
        if (
          inSpan(block.open) ||
          inSpan(block.close) ||
          block.elses.some(inSpan)
        ) {
          if (
            !matched ||
            block.close.end - block.open.start <
              matched.close.end - matched.open.start
          ) {
            matched = block;
          }
        }
      }

      if (!matched) {
        return null;
      }

      const toHighlight = (
        span: OffsetSpan,
      ): monaco.languages.DocumentHighlight => {
        const startPos = model.getPositionAt(span.start);
        const endPos = model.getPositionAt(span.end);
        return {
          range: new monaco.Range(
            startPos.lineNumber,
            startPos.column,
            endPos.lineNumber,
            endPos.column,
          ),
          kind: monaco.languages.DocumentHighlightKind.Read,
        };
      };

      return [
        toHighlight(matched.open),
        ...matched.elses.map(toHighlight),
        toHighlight(matched.close),
      ];
    },
  });
}
