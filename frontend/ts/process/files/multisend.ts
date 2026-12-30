import {
  activeSelection,
  selectCharacter,
  selectChat,
} from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import { v4 } from "uuid";
import { downloadFile } from "src/ts/core/globalApi.svelte";
import { isTauri } from "src/ts/core/platform";
import { HypaProcesser } from "../memory/hypamemory";
import { BufferToText as BufferToText, selectMultipleFile } from "src/ts/util/util";
import { postInlayAsset } from "./inlays";
import { z } from "zod";

/** Validates one pdf.js text-content item at the parser boundary. */
const pdfTextItemSchema = z.strictObject({ str: z.string() });

type sendFileArg = {
  file: string;
  query: string;
};

const MEDIA_EXTENSIONS = new Set([
  //image format
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "avif",

  //audio format
  "wav",
  "mp3",
  "ogg",
  "flac",

  //video format
  "mp4",
  "webm",
  "mpeg",
  "avi",
]);

async function resolvePoTarget(
  targetCharacterId: string,
  targetChatId: string,
) {
  // Re-activate the captured target if the selection moved during multi-send.
  if (activeSelection.chaId !== targetCharacterId) {
    selectCharacter(targetCharacterId);
  }
  if (activeSelection.chatId !== targetChatId) {
    selectChat(targetChatId);
  }
  const sql = await getSqlStorage();
  const [currentChar, currentChat, messages] = await Promise.all([
    sql.character.read(targetCharacterId, "chaId", "name").catch(() => null),
    sql.chat.read(targetChatId, "id").catch(() => null),
    loadChatMessages(sql, targetChatId),
  ]);
  if (!currentChar || !currentChat) {
    throw new Error("The multi-send target chat is no longer available");
  }
  return { currentChar, messages };
}

interface PoState {
  result: string;
  msgId: string;
  note: string;
  speaker: string;
  parseMode: number;
}

interface PoStep {
  state: PoState;
  stop: boolean;
}

function poMessageText(state: PoState): string {
  let text = state.msgId;
  if (state.speaker !== "") text = `Speaker: ${state.speaker}\n${text}`;
  if (state.note !== "") text = `Note: ${state.note}\n${text}`;
  return text;
}

function formatPoMsgstr(data: string): string {
  return data
    .split("\n")
    .filter((a) => {
      return a !== "";
    })
    .map((str) => {
      return `"${str.replaceAll('"', '\\"')}"`;
    })
    .join("\n");
}

async function flushPoBlankLine(
  state: PoState,
  targetChatId: string,
  targetCharacterId: string,
): Promise<PoState> {
  if (state.msgId === "") {
    return { ...state, result: state.result + "\n" };
  }
  const text = poMessageText(state);
  // Validate the target before sending, then read the produced response.
  await resolvePoTarget(targetCharacterId, targetChatId);
  const sql = await getSqlStorage();
  await sql.message.create(targetChatId, {
    chatId: v4(),
    illustrations: [],
    role: "user",
    data: text,
    saying: "",
    time: Date.now(),
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  });
  const { sendChat } = await import("../index.svelte");
  await sendChat(-1, { targetCharacterId, targetChatId });
  const target = await resolvePoTarget(targetCharacterId, targetChatId);
  const res = target.messages.at(-1);
  if (!res) throw new Error("No response message was produced");
  const msgStr = formatPoMsgstr(res.data);
  const next: PoState = {
    ...state,
    result: state.result + `msgstr ""\n${msgStr}\n\n`,
    note: "",
    speaker: "",
    msgId: "",
  };
  if (isTauri) await downloadFile("translated.po", next.result);
  return next;
}

function isQuotedPoLine(line: string): boolean {
  return line.startsWith('"') && line.endsWith('"');
}

function poMsgIdLine(state: PoState, line: string): PoState {
  const msgId = line
    .replace("msgid ", "")
    .trim()
    .replaceAll('\\"', "♠#")
    .replaceAll('"', "")
    .replaceAll("♠#", '\\"');
  return {
    ...state,
    parseMode: msgId === "" ? 1 : 0,
    msgId,
    result: state.result + line + "\n",
  };
}

function poQuotedLine(state: PoState, line: string): PoState {
  return {
    ...state,
    msgId: state.msgId + line.substring(1, line.length - 1).replaceAll('\\"', '"'),
    result: state.result + line + "\n",
  };
}

function poMsgstrLine(state: PoState, line: string): PoState {
  if (state.msgId === "") {
    return { ...state, result: state.result + line + "\n", parseMode: 0 };
  }
  return { ...state, parseMode: 2 };
}

function applyPoLine(state: PoState, line: string, index: number): PoStep {
  if (line.startsWith("#. Note =")) {
    return {
      state: { ...state, note: line.replace("#. Notes =", "").trim() },
      stop: false,
    };
  }
  if (line.startsWith("#. Speaker =")) {
    return {
      state: { ...state, speaker: line.replace("#. Speaker =", "").trim() },
      stop: false,
    };
  }
  if (line.startsWith("msgid")) {
    return { state: poMsgIdLine(state, line), stop: false };
  }
  if (state.parseMode === 1 && isQuotedPoLine(line)) {
    return { state: poQuotedLine(state, line), stop: false };
  }
  if (line.startsWith("msgstr")) {
    return { state: poMsgstrLine(state, line), stop: false };
  }
  if (state.parseMode === 2 && isQuotedPoLine(line)) {
    return { state, stop: false };
  }
  return {
    state: { ...state, result: state.result + line + "\n" },
    stop: index > 100,
  };
}

async function sendPofile(arg: sendFileArg) {
  const targetCharacterId = activeSelection.chaId;
  const targetChatId = activeSelection.chatId;
  if (!targetCharacterId || !targetChatId) {
    throw new Error("No chat is selected for multi-send");
  }
  let state: PoState = {
    result: "",
    msgId: "",
    note: "",
    speaker: "",
    parseMode: 0,
  };
  const lines = arg.file.split("\n");
  for (let i = 0; i < lines.length; i++) {
    console.log(i);
    const line = lines[i];
    if (line === "") {
      state = await flushPoBlankLine(state, targetChatId, targetCharacterId);
      continue;
    }
    const step = applyPoLine(state, line, i);
    state = step.state;
    if (step.stop) break;
  }
  await downloadFile("translated.po", state.result);
}

async function buildHypaMessage(
  texts: string[],
  query: string,
): Promise<string> {
  const hypa = new HypaProcesser();
  void hypa.addText(texts);
  const result = await hypa.similaritySearch(query);
  let message = "";
  for (let i = 0; i < result.length; i++) {
    message += "\n" + result[i];
    if (i > 5) break;
  }
  console.log(message);
  return Buffer.from(`<File>\n${message}\n</File>\n`).toString("base64");
}

async function sendPDFFile(arg: sendFileArg) {
  const pdfjsLib = await import("pdfjs-dist");
  const pdfjsWorker = await import("pdfjs-dist/build/pdf.worker?worker&url");
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker.default;
  const pdf = await pdfjsLib.getDocument({ data: arg.file }).promise;
  const texts: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    for (const item of content.items) {
      const parsed = pdfTextItemSchema.safeParse(item);
      if (parsed.success) texts.push(parsed.data.str);
    }
  }
  console.log(texts);
  return await buildHypaMessage(texts, arg.query);
}

async function sendTxtFile(arg: sendFileArg) {
  const lines = arg.file.split("\n").filter((a) => {
    return a !== "";
  });
  return await buildHypaMessage(lines, arg.query);
}

async function sendXMLFile(arg: sendFileArg) {
  const nodeTexts: string[] = [];
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(arg.file, "text/xml");
  const nodes = xmlDoc.getElementsByTagName("*");
  for (const node of nodes) nodeTexts.push(node.textContent);

  return await buildHypaMessage(nodeTexts, arg.query);
}

type postFileResult =
  | postFileResultAsset
  | postFileResultVoid
  | postFileResultText;

type postFileResultAsset = {
  data: string;
  type: "asset";
};

type postFileResultVoid = {
  type: "void";
};

type postFileResultText = {
  data: string;
  type: "text";
  name: string;
};

type SelectedFile = { name: string; data: Uint8Array };

async function postTextChatFile(
  file: SelectedFile,
  xquery: string,
  kind: "pdf" | "xml" | "txt",
): Promise<postFileResult> {
  if (kind === "pdf") {
    return {
      type: "text",
      data: await sendPDFFile({
        file: BufferToText(file.data),
        query: xquery,
      }),
      name: file.name,
    };
  }
  if (kind === "xml") {
    return {
      type: "text",
      data: await sendXMLFile({
        file: BufferToText(file.data),
        query: xquery,
      }),
      name: file.name,
    };
  }
  return {
    type: "text",
    data: await sendTxtFile({
      file: BufferToText(file.data),
      query: xquery,
    }),
    name: file.name,
  };
}

async function postSingleChatFile(
  file: SelectedFile,
  xquery: string,
  extention: string | undefined,
): Promise<postFileResult | null> {
  if (extention === "po") {
    await sendPofile({
      file: BufferToText(file.data),
      query: xquery,
    });
    return {
      type: "void",
    };
  }
  if (extention === "pdf" || extention === "xml" || extention === "txt") {
    return await postTextChatFile(file, xquery, extention);
  }
  if (MEDIA_EXTENSIONS.has(extention ?? "")) {
    const postData = await postInlayAsset(file);
    if (!postData) return null;
    return {
      data: postData,
      type: "asset",
    };
  }
  return null;
}

export async function postChatFile(
  query:
    | string
    | {
        name: string;
        data: Uint8Array;
      },
): Promise<postFileResult[] | null> {
  const files =
    typeof query === "string"
      ? await selectMultipleFile([
          //image format
          "jpg",
          "jpeg",
          "png",
          "webp",
          "gif",
          "avif",

          //audio format
          "wav",
          "mp3",
          "ogg",
          "flac",

          //video format
          "mp4",
          "webm",
          "mpeg",
          "avi",

          //other format
          "po",
          // 'pdf',
          "txt",
        ])
      : [query];

  if (!files) return null;

  const xquery = typeof query === "string" ? query : "";
  const results: postFileResult[] = [];

  for (const file of files) {
    const extention = file.name.split(".").at(-1);
    console.log(extention);
    const result = await postSingleChatFile(file, xquery, extention);
    if (result) results.push(result);
  }

  return results;
}