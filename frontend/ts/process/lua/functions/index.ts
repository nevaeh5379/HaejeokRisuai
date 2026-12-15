import type {
  DeclareApiFn,
  ScriptingApiContext,
  ScriptingApiDefinition,
} from "../types";

import { getChatVarApi } from "./vars/getChatVar";
import { setChatVarApi } from "./vars/setChatVar";
import { setChatVarChangedApi } from "./vars/setChatVarChanged";
import { getGlobalVarApi } from "./vars/getGlobalVar";

import { alertErrorApi } from "./alert/alertError";
import { alertNormalApi } from "./alert/alertNormal";
import { alertInputApi } from "./alert/alertInput";
import { alertSelectApi } from "./alert/alertSelect";
import { alertConfirmApi } from "./alert/alertConfirm";

import { stopChatApi } from "./chat/stopChat";
import { getChatMainApi } from "./chat/getChatMain";
import { getChatDataApi } from "./chat/getChatData";
import { getChatRoleApi } from "./chat/getChatRole";
import { getRecentChatsMainApi } from "./chat/getRecentChatsMain";
import { setChatApi } from "./chat/setChat";
import { setChatRoleApi } from "./chat/setChatRole";
import { cutChatApi } from "./chat/cutChat";
import { removeChatApi } from "./chat/removeChat";
import { addChatApi } from "./chat/addChat";
import { insertChatApi } from "./chat/insertChat";
import { getChatLengthApi } from "./chat/getChatLength";
import { getFullChatMainApi } from "./chat/getFullChatMain";
import { setFullChatMainApi } from "./chat/setFullChatMain";
import { getCharacterLastMessageApi } from "./chat/getCharacterLastMessage";
import { getUserLastMessageApi } from "./chat/getUserLastMessage";

import { getCharacterImageMainApi } from "./character/getCharacterImageMain";
import { getNameApi } from "./character/getName";
import { setNameApi } from "./character/setName";
import { getDescriptionApi } from "./character/getDescription";
import { setDescriptionApi } from "./character/setDescription";
import { getCharacterFirstMessageApi } from "./character/getCharacterFirstMessage";
import { setCharacterFirstMessageApi } from "./character/setCharacterFirstMessage";
import { getAuthorsNoteApi } from "./character/getAuthorsNote";
import { setAuthorsNoteMainApi } from "./character/setAuthorsNoteMain";
import { getBackgroundEmbeddingApi } from "./character/getBackgroundEmbedding";
import { setBackgroundEmbeddingApi } from "./character/setBackgroundEmbedding";

import { getPersonaImageMainApi } from "./persona/getPersonaImageMain";
import { getPersonaNameApi } from "./persona/getPersonaName";
import { getPersonaDescriptionApi } from "./persona/getPersonaDescription";

import { getLoreBooksMainApi } from "./lorebook/getLoreBooksMain";
import { getModuleSandboxMainApi } from "./lorebook/getModuleSandboxMain";
import { upsertLocalLoreBookApi } from "./lorebook/upsertLocalLoreBook";
import { loadLoreBooksMainApi } from "./lorebook/loadLoreBooksMain";

import { getTokensApi } from "./llm/getTokens";
import { similarityApi } from "./llm/similarity";
import { llmMainApi } from "./llm/llmMain";
import { simpleLlmApi } from "./llm/simpleLlm";
import { axLlmMainApi } from "./llm/axLlmMain";

import { requestApi } from "./network/request";
import { generateImageApi } from "./network/generateImage";

import { sleepApi } from "./util/sleep";
import { cbsApi } from "./util/cbs";
import { logMainApi } from "./util/logMain";
import { reloadDisplayApi } from "./util/reloadDisplay";
import { reloadChatApi } from "./util/reloadChat";
import { hashApi } from "./util/hash";

const SCRIPTING_API_DEFINITIONS: readonly ScriptingApiDefinition[] = [
  // vars
  getChatVarApi,
  setChatVarApi,
  setChatVarChangedApi,
  getGlobalVarApi,
  // alert
  alertErrorApi,
  alertNormalApi,
  alertInputApi,
  alertSelectApi,
  alertConfirmApi,
  // chat
  stopChatApi,
  getChatMainApi,
  getChatDataApi,
  getChatRoleApi,
  getRecentChatsMainApi,
  setChatApi,
  setChatRoleApi,
  cutChatApi,
  removeChatApi,
  addChatApi,
  insertChatApi,
  getChatLengthApi,
  getFullChatMainApi,
  setFullChatMainApi,
  getCharacterLastMessageApi,
  getUserLastMessageApi,
  // character
  getCharacterImageMainApi,
  getNameApi,
  setNameApi,
  getDescriptionApi,
  setDescriptionApi,
  getCharacterFirstMessageApi,
  setCharacterFirstMessageApi,
  getAuthorsNoteApi,
  setAuthorsNoteMainApi,
  getBackgroundEmbeddingApi,
  setBackgroundEmbeddingApi,
  // persona
  getPersonaImageMainApi,
  getPersonaNameApi,
  getPersonaDescriptionApi,
  // lorebook
  getLoreBooksMainApi,
  getModuleSandboxMainApi,
  upsertLocalLoreBookApi,
  loadLoreBooksMainApi,
  // llm
  getTokensApi,
  similarityApi,
  llmMainApi,
  simpleLlmApi,
  axLlmMainApi,
  // network
  requestApi,
  generateImageApi,
  // util
  sleepApi,
  cbsApi,
  logMainApi,
  reloadDisplayApi,
  reloadChatApi,
  hashApi,
];

/**
 * Registers all scripting API functions on the target runtime using the provided context.
 * 제공된 컨텍스트를 사용하여 모든 스크립팅 API 함수를 대상 런타임에 등록합니다.
 */
export function registerScriptingApis(
  declareAPI: DeclareApiFn,
  ctx: ScriptingApiContext,
): void {
  for (const api of SCRIPTING_API_DEFINITIONS) {
    declareAPI(api.name, api.create(ctx));
  }
}
