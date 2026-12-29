import { materializeChatNote } from "src/ts/chat/authorNote";
import { alert } from "src/ts/gui/alert";
import { downloadFile } from "src/ts/core/globalApi.svelte";
import * as m from "src/paraglide/messages";
import { parseMarkdownSafe } from "src/ts/parser/parser.svelte";
import { getUserName } from "src/ts/util/util";
import { findCharacterbyId } from "src/ts/character/lookup";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { translateHTML } from "src/ts/translator/translator";
import {
  loadPortableBranchGraphForExport,
  type PortableBranchGraph,
} from "@risuai/backup-core/format/portableBranches";
import type {
  ChatFolder,
  Message,
} from "@risuai/protocol/domain/database.ts";

const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

/** Export payload formats offered by the interactive flow. */
export type ChatExportFormat =
  /** Compatibility JSON (risuChat v2), current timeline only. */
  | "json-compatible"
  /** HaejeokRisuAI JSON (haejeokChat v1) including the branch graph. */
  | "json-haejeok"
  /** Plain text dump. */
  | "txt"
  /** Standalone HTML document. */
  | "html"
  /** HTML table copied to the clipboard. */
  | "html-embed";

/** Optional knobs for {@link exportChat}. */
export interface ChatExportOptions {
  /** Translate message content while rendering HTML formats. */
  translate?: boolean;
  /** Replace the character name with a placeholder while rendering HTML formats. */
  anonymous?: boolean;
  /** Reports per-message progress for render passes that may run long. */
  onProgress?: (done: number, total: number) => void;
}

/** JSON wire format for the single-chat export. */
type ChatJsonExportMode = "compatible" | "native";

/** Persisted chat fields plus hydrated messages for export payloads. */
type ExportChat = ChatFields & {
  message: Message[];
  /** @deprecated Session-level branching, retained for migration only. */
  branch?: unknown;
  branchState?: unknown;
};

/** Character fields needed to render an export. */
interface ExportCharacterFields {
  type?: string;
  name: string;
  firstMessage: string;
  alternateGreetings?: string[];
}

/** All records an export needs, loaded from SQL storage. */
interface ExportChatSource {
  chat: ExportChat;
  characterId: string;
  character: ExportCharacterFields;
  folders: ChatFolder[];
}

/**
 * Assembles an export-ready chat record from persisted SQL rows.
 *
 * The persisted row set covers every data field of {@link ChatFields}; the
 * runtime-only hydration fields (messageTotal, messagesLoaded, ...) are
 * intentionally absent from exports.
 *
 * @param fields - Persisted chat row fields keyed by column name.
 * @param messages - Full message list for the chat.
 * @returns A chat record shaped for export payloads.
 */
function assembleExportChat(
  fields: ChatFields,
  messages: Message[],
): ExportChat {
  return { ...fields, message: messages };
}

/**
 * Loads every record an export needs, straight from SQL storage.
 *
 * @param chatId - Target chat identifier.
 * @returns The chat record, owning character fields, and folder list.
 */
async function loadExportSource(chatId: string): Promise<ExportChatSource> {
  const sql = await getSqlStorage();
  const fields = await sql.chat.read(chatId, ...CHAT_READ_KEYS);
  const characterId = fields.characterId;
  if (!characterId) {
    throw new Error(`Chat ${chatId} is not linked to a character`);
  }
  const messages = await sql.message.list(chatId, { mode: "full" });
  const character = await sql.character.read(
    characterId,
    "type",
    "name",
    "firstMessage",
    "alternateGreetings",
  );
  // Chat folder records are not part of the SQL character schema; the legacy
  // aggregate carried them per character. Exports run without folder metadata.
  const folders: ChatFolder[] = [];
  return {
    chat: assembleExportChat(fields, messages),
    characterId,
    character,
    folders,
  };
}

/** Strips characters that are invalid in file names across platforms. */
function sanitizeExportFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*.,]/g, "");
}

/** Portable message wire shape emitted by JSON and HTML exports. */
type PortableExportMessage = Omit<Message, "id"> & { chatId: string };

/** Portable chat payload emitted by JSON and embedded HTML exports. */
type PortableExportChat = Omit<ExportChat, "message"> & {
  message: PortableExportMessage[];
};

/**
 * Maps a domain {@link Message} to the portable export wire shape (`chatId` instead of `id`).
 * 도메인 {@link Message}를 이식 가능한 내보내기 포맷(`id` 대신 `chatId`)으로 변환함.
 *
 * @param message - Domain message record. 도메인 메시지 레코드.
 * @returns Portable message carrying `chatId`. `chatId`를 포함한 이식용 메시지.
 */
function toPortableExportMessage(message: Message): PortableExportMessage {
  const { id, ...rest } = message;
  return { ...rest, chatId: id };
}

/**
 * Strips runtime-only branch state and maps messages to the portable `chatId`
 * wire format so the payload stays compatible across exports and imports.
 * 런타임 전용 분기 상태를 제거하고 메시지를 이식 가능한 `chatId` 포맷으로
 * 매핑해 내보내기·가져오기 간 호환성을 유지함.
 *
 * @param chat - Materialized chat record. 구체화된 채팅 레코드.
 * @returns Portable chat without branch bookkeeping fields. 분기 관리 필드가 제거된 이식용 채팅.
 */
function cleanChatForExport(chat: ExportChat): PortableExportChat {
  const { message, ...rest } = chat;
  const exported: PortableExportChat = {
    ...rest,
    message: message.map(toPortableExportMessage),
  };
  delete exported.branch;
  delete exported.branchState;
  delete exported.activeBranchId;
  return exported;
}

/**
 * Builds the JSON payload for a single-chat export.
 *
 * @param chat - Materialized chat record.
 * @param mode - Wire format to emit.
 * @param folders - Folder records referenced by the chat.
 * @param graph - Branch graph; required for the native format.
 * @returns Serializable export payload.
 */
function buildChatJsonExportPayload(
  chat: ExportChat,
  mode: ChatJsonExportMode,
  folders: ChatFolder[],
  graph?: PortableBranchGraph,
) {
  const exportedChat = cleanChatForExport(chat);
  if (mode === "native") {
    if (!graph) {
      throw new Error(
        "Persistent branch graph is required for native chat export",
      );
    }

    return {
      type: "haejeokChat" as const,
      ver: 1 as const,
      data: {
        chat: exportedChat,
        branchGraph: graph,
      },
      folders,
    };
  }
  return {
    type: "risuChat" as const,
    ver: 2 as const,
    data: exportedChat,
    folders,
  };
}

/**
 * Exports one chat as compatibility or Haejeok JSON.
 *
 * @param chatId - Target chat identifier; also the branch graph root.
 * @param source - Loaded export source records.
 * @param mode - Wire format to emit.
 * @param date - ISO timestamp used in the file name.
 */
async function exportChatJson(
  chatId: string,
  source: ExportChatSource,
  mode: ChatJsonExportMode,
  date: string,
): Promise<void> {
  const { chat, character, folders: allFolders } = source;
  const folders = chat.folderId
    ? allFolders.filter((folder) => folder.id === chat.folderId)
    : [];

  let branchGraph: PortableBranchGraph | undefined;
  if (mode === "native") {
    const branchStorage = await getSqlStorage();
    branchGraph = await loadPortableBranchGraphForExport(
      chatId,
      async (id: string) => {
        const graph = await branchStorage.branch.graph(id);
        return {
          ...graph,
          messages: graph.messages.map(toPortableExportMessage),
        };
      },
      async (id: string, branchId: string) => {
        const messages = await branchStorage.branch.messages(id, branchId, {
          mode: "full",
        });
        return messages.map(toPortableExportMessage);
      },
    );
  }

  const payload = buildChatJsonExportPayload(
    await materializeChatNote(chat),
    mode,
    folders,
    branchGraph,
  );
  const suffix = mode === "native" ? "haejeok" : "compatible";
  const fileName =
    sanitizeExportFileName(`${character.name}_${date}_chat_${suffix}`) +
    ".json";
  if (!(await downloadFile(fileName, JSON.stringify(payload)))) {
    throw new Error("Chat JSON export could not be written to disk");
  }
}

/**
 * Exports one chat as a plain text dump.
 *
 * @param source - Loaded export source records.
 * @param date - ISO timestamp used in the file name.
 */
async function exportChatTxt(
  source: ExportChatSource,
  date: string,
): Promise<void> {
  const { chat, character } = source;
  const parts: string[] = [];
  for (const v of chat.message) {
    if (v.saying) {
      const sayingChar = await findCharacterbyId(v.saying);
      parts.push(`--${sayingChar.name}\n${v.data}`);
    } else {
      const userName =
        v.role === "char" ? character.name : await getUserName();
      parts.push(`--${userName}\n${v.data}`);
    }
  }
  let text = parts.join("\n\n");

  if (character.type !== "group") {
    text = `--${character.name}\n${character.firstMessage}\n\n` + text;
  }

  const fileName =
    sanitizeExportFileName(`${character.name}_${date}_chat`) + ".txt";
  if (!(await downloadFile(fileName, text))) {
    throw new Error("Chat TXT export could not be written to disk");
  }
}

/**
 * Builds the per-message HTML pipeline: markdown parsing, optional
 * translation, and optional character-name anonymization.
 *
 * @param source - Loaded export source records.
 * @param options - Rendering knobs.
 * @returns An async parser for one message body.
 */
function createHtmlMessageParser(
  source: ExportChatSource,
  options: ChatExportOptions,
) {
  const { character } = source;
  const escapedName = character.name.replace(
    /[-/\\^$*+?.()|[\]{}]/g,
    "\\$&",
  );
  return async (value: string): Promise<string> => {
    let parsed = parseMarkdownSafe(value);

    if (options.translate) parsed = await translateHTML(parsed, false, "", -1);

    if (options.anonymous) {
      parsed = parsed.replace(new RegExp(`${escapedName}`, "gi"), "×××");
    }

    return parsed;
  };
}

/**
 * Resolves the display name for one rendered message.
 *
 * @param v - Message being rendered.
 * @param characterName - Owning character name.
 * @param anonymous - Whether persona names are hidden.
 * @returns The speaker name for the HTML output.
 */
async function resolveMessageSpeaker(
  v: Message,
  characterName: string,
  anonymous: boolean,
): Promise<string> {
  if (v.saying) return (await findCharacterbyId(v.saying)).name;
  if (v.role === "char") return characterName;
  return anonymous ? "×××" : await getUserName();
}

/**
 * Renders every message row through the shared HTML parser pipeline,
 * formatting each row with the provided template function.
 * 모든 메시지 행을 공용 HTML 파이프라인으로 렌더링하고, 각 행을 제공된 템플릿
 * 함수로 서식 지정함.
 */
async function renderChatRows(
  source: ExportChatSource,
  options: ChatExportOptions,
  formatRow: (name: string, parsedHtml: string) => string,
): Promise<string> {
  const { chat, character } = source;
  const parse = createHtmlMessageParser(source, options);
  let html = "";
  let i = 0;
  for (const v of chat.message) {
    options.onProgress?.(i++, chat.message.length);
    const name = await resolveMessageSpeaker(
      v,
      character.name,
      !!options.anonymous,
    );
    html += formatRow(name, await parse(v.data));
  }
  return html;
}

/** Static CSS block shared by the standalone chat HTML export. */
const CHAT_HTML_STYLE = `
                            body{
                                font-family: Arial, sans-serif;
                                display: flex;
                                justify-content: center;
                            }
                            .container{
                                max-width: 800px;
                                padding: 1rem;
                                border-radius: 10px;
                                display: flex;
                                flex-direction: column;
                                gap: 1rem;
                            }
                            .chat{
                                background: #f0f0f0;
                                padding: 1rem;
                                border-radius: 10px;
                                display: flex;
                                flex-direction: column;
                            }
                            .idat{
                                display: none;
                            }
                            h2{
                                margin: 0;
                            }
                            .chat div{
                                margin-top: 0.5rem;
                                break-word: break-all;
                            }
                        `;

/**
 * Builds the standalone HTML document around pre-rendered chat rows.
 * 미리 렌더링된 채팅 행들을 감싸 독립형 HTML 문서를 생성함.
 */
async function buildChatHtmlDocument(
  source: ExportChatSource,
  options: ChatExportOptions,
  chatContentHTML: string,
): Promise<string> {
  const { chat, character } = source;
  const parse = createHtmlMessageParser(source, options);
  const firstMessage = await parse(
    chat.fmIndex === -1
      ? character.firstMessage
      : (character.alternateGreetings?.[chat.fmIndex ?? 0] ?? ""),
  );
  const embeddedChat = JSON.stringify({
    ...chat,
    message: chat.message.map(toPortableExportMessage),
  })
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `
                <!DOCTYPE html>
                <html>
                    <head>
                        <title>${character.name} Chat</title>
                        <style>${CHAT_HTML_STYLE}</style>
                    </head>
                    <body>
                        <div class="container">
                            <div class="chat">
                                <h2>${character.name}</h2>
                                <div>${firstMessage}</div>
                            </div>
                            ${chatContentHTML}
                        </div>
                        <div class="idat">${embeddedChat}</div>
                    </body>
            `;
}

/**
 * Exports one chat as a standalone HTML document.
 *
 * @param source - Loaded export source records.
 * @param options - Rendering knobs and progress hook.
 * @param date - ISO timestamp used in the file name.
 */
async function exportChatHtmlFile(
  source: ExportChatSource,
  options: ChatExportOptions,
  date: string,
): Promise<void> {
  const { character } = source;
  const chatContentHTML = await renderChatRows(
    source,
    options,
    (name, parsedHtml) => `<div class="chat">
                <h2>${name}</h2>
                <div>${parsedHtml}</div>
            </div>`,
  );
  const doc = await buildChatHtmlDocument(source, options, chatContentHTML);
  const fileName =
    sanitizeExportFileName(`${character.name}_${date}_chat`) + ".html";
  if (!(await downloadFile(fileName, doc))) {
    throw new Error("Chat HTML export could not be written to disk");
  }
}

/**
 * Exports one chat as an HTML table copied to the clipboard.
 *
 * @param source - Loaded export source records.
 * @param options - Rendering knobs and progress hook.
 */
async function exportChatHtmlEmbed(
  source: ExportChatSource,
  options: ChatExportOptions,
): Promise<void> {
  const { character } = source;
  const parse = createHtmlMessageParser(source, options);
  const chatContentHTML = await renderChatRows(
    source,
    options,
    (name, parsedHtml) => `<tr>
                <td>${name}</td>
                <td>${parsedHtml}</td>
            </tr>`,
  );

  const template = `
                <table>
                    <tr>
                        <th>Character</th>
                        <th>Message</th>
                    </tr>
                    <tr>
                        <td>${character.name}</td>
                        <td>${await parse(character.firstMessage)}</td>
                    </tr>
                    ${chatContentHTML}
                </table>
                <p>Chat from Risuai</p>
            `;

  const item = new ClipboardItem({
    "text/html": new Blob([template], { type: "text/html" }),
    "text/plain": new Blob([template], { type: "text/plain" }),
  });
  await navigator.clipboard.write([item]);
}

/**
 * Presents the format chooser and the JSON sub-chooser.
 *
 * @returns The selected format, or `null` when the user cancels.
 */
async function selectExportFormat(): Promise<ChatExportFormat> {
  const mode = await alert.select([
    "Export as JSON",
    "Export as TXT",
    "Export as HTML File",
    "Export as HTML Embed",
  ]);
  if (mode === "0") {
    const jsonMode = await alert.select([
      m.exportChatJsonCompatible(),
      m.exportChatJsonHaejeok(),
    ]);
    if (jsonMode === "0") return "json-compatible";
    if (jsonMode === "1") return "json-haejeok";
    throw new Error(`INvalid jsonMode value: ${jsonMode}`);
  }
  if (mode === "1") return "txt";
  if (mode === "2") return "html";
  if (mode === "3") return "html-embed";

  throw new Error(`Invalid format value: ${mode}`)
}

/**
 * Runs the interactive export flow: asks the user for the format (and the
 * HTML rendering options), then delegates to {@link exportChat}. Owns all
 * user-facing alerts for the export action.
 *
 * @param chatId - Identifier of the chat to export.
 */
export async function exportChatInteractive(chatId: string): Promise<void> {
  try {
    const format: ChatExportFormat = await selectExportFormat();


    const isHtml = format === "html" || format === "html-embed";
    const translate: boolean = isHtml
      ? (await alert.select([
        m.translateContent(),
        m.doNotTranslate(),
      ])) === "0"
      : false;
    const anonymous: boolean = isHtml
      ? (await alert.select([
        m.includePersonaName(),
        m.hidePersonaName(),
      ])) === "1"
      : false;

    await exportChat(chatId, format, {
      translate,
      anonymous,
      onProgress: (done, total) => {
        alert.wait(`Translating... ${done}/${total}`);
      },
    });
    alert.normal(
      format === "html-embed" ? m.clipboardSuccess() : m.successExport(),
    );
  } catch (error) {
    void alert.error(error instanceof Error ? error : String(error));
  }
}

/**
 * Exports one chat in the requested format.
 *
 * Read-only: every record is loaded from SQL storage and delivered through
 * a download or the clipboard, so no reactive-state hydration is required
 * beforehand. Throws on any failure; {@link exportChatInteractive} owns the
 * user-facing alerts.
 *
 * @param chatId - Identifier of the chat to export.
 * @param format - Payload format to produce.
 * @param options - Rendering knobs (HTML formats) and progress hook.
 */
export async function exportChat(
  chatId: string,
  format: ChatExportFormat,
  options: ChatExportOptions = {},
): Promise<void> {
  const source = await loadExportSource(chatId);
  const date = new Date().toJSON();

  switch (format) {
    case "json-compatible":
      await exportChatJson(chatId, source, "compatible", date);
      break;
    case "json-haejeok":
      await exportChatJson(chatId, source, "native", date);
      break;
    case "txt":
      await exportChatTxt(source, date);
      break;
    case "html":
      await exportChatHtmlFile(source, options, date);
      break;
    case "html-embed":
      await exportChatHtmlEmbed(source, options);
      break;
  }
}
