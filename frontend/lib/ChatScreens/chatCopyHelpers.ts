import DOMPurify from "dompurify";
import { getFileSrc } from "src/ts/core/globalApi.svelte";
import { getModelInfo } from "src/ts/model/modellist";
import {
  ParseMarkdown,
  type CbsConditions,
} from "../../ts/parser/parser.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { MessageGenerationInfo } from "@risuai/protocol/domain/database.ts";
import { capitalize, getUserIcon, getUserName } from "src/ts/util/util";
import * as m from "src/paraglide/messages";
import { alertClear, alertNormal, alertWait } from "../../ts/gui/alert";
import { loadFullCharacter } from "./chatHelpers";

/** Options needed to copy one rendered chat message. */
/** 렌더링된 채팅 메시지 하나를 복사하는 데 필요한 옵션. */
export interface CopyMessageOptions {
  copyText: string;
  activeCharacter: { readonly image?: string } | null;
  scriptIdx: number;
  cbsConditions: CbsConditions;
  chatTarget?: ChatExecutionTarget;
  role: string;
  name: string;
  generationInfo: MessageGenerationInfo | null | undefined;
  onCopiedStatus: (message: string) => void;
}

/**
 * Escapes HTML special characters for safe interpolation into generated markup.
 * 생성된 마크업에 안전하게 삽입하도록 HTML 특수 문자를 이스케이프함.
 *
 * @param text - Raw text to escape. 이스케이프할 원시 텍스트.
 * @returns Escaped HTML text. 이스케이프된 HTML 텍스트.
 */
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Checks whether a URL may be embedded into copied rich HTML.
 * 복사된 리치 HTML에 포함할 수 있는 URL인지 확인함.
 *
 * @param url - Candidate URL. 후보 URL.
 * @returns True when the URL uses an allowed asset or web scheme. 허용된 자산 또는 웹 스킴이면 true.
 */
function isAllowedAssetUrl(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "data:"
    );
  } catch {
    return false;
  }
}

/**
 * Reads a Blob as a data URL string.
 * Blob을 데이터 URL 문자열로 읽음.
 *
 * @param blob - Blob to encode. 인코딩할 Blob.
 * @returns Data URL string. 데이터 URL 문자열.
 */
function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("FileReader did not return a string"));
      }
    };
    reader.onerror = () => reject(new Error("Failed to read blob"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Loads an HTML image and resolves after it decodes or fails.
 * HTML 이미지를 로드하고 디코딩 또는 실패 후 완료됨.
 *
 * @param source - Image source URL. 이미지 소스 URL.
 * @returns Loaded image element. 로드된 이미지 요소.
 */
function loadHtmlImage(source: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Failed to load image"));
    image.src = source;
  });
}

/**
 * Fetches an image and converts it into a JPEG data URL.
 * 이미지를 가져와 JPEG 데이터 URL로 변환함.
 *
 * @param url - Image URL to fetch. 가져올 이미지 URL.
 * @param quality - JPEG encoding quality. JPEG 인코딩 품질.
 * @param errorLabel - Label used when logging failures. 실패 로그에 사용할 라벨.
 * @returns JPEG data URL, or null on failure. JPEG 데이터 URL 또는 실패 시 null.
 */
async function fetchImageAsDataUrl(
  url: string,
  quality: number,
  errorLabel: string,
): Promise<string | null> {
  try {
    const fetchUrl = url.startsWith("/") ? window.location.origin + url : url;
    const response = await fetch(fetchUrl);
    if (!response.ok) return null;
    const blob = await response.blob();
    const dataUrl = await readBlobAsDataUrl(blob);
    const image = await loadHtmlImage(dataUrl);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not get 2D canvas context");
    canvas.width = image.width;
    canvas.height = image.height;
    context.drawImage(image, 0, 0);
    return canvas.toDataURL("image/jpeg", quality);
  } catch (error) {
    console.error(errorLabel, error);
    return null;
  }
}

/**
 * Resolves an allowed image source into an embeddable data URL.
 * 허용된 이미지 소스를 포함 가능한 데이터 URL로 변환함.
 *
 * @param source - Source URL or data URL. 소스 URL 또는 데이터 URL.
 * @param quality - JPEG encoding quality for fetched images. 가져온 이미지의 JPEG 품질.
 * @param errorLabel - Label used when logging failures. 실패 로그에 사용할 라벨.
 * @returns Embeddable data URL, or null when unavailable. 포함 가능한 데이터 URL 또는 사용할 수 없으면 null.
 */
async function resolveIconSource(
  source: string,
  quality: number,
  errorLabel: string,
): Promise<string | null> {
  if (!source || !isAllowedAssetUrl(source)) return null;
  if (source.startsWith("data:")) return source;
  return fetchImageAsDataUrl(source, quality, errorLabel);
}

/**
 * Applies theme colors to rendered message markup before rich copy.
 * 리치 복사 전에 렌더링된 메시지 마크업에 테마 색상을 적용함.
 *
 * @param doc - Parsed message document. 파싱된 메시지 문서.
 * @param root - Root element containing theme CSS variables. 테마 CSS 변수를 가진 루트 요소.
 */
function applyThemeStyles(doc: Document, root: HTMLElement): void {
  const rootStyle = root.style;
  doc.querySelectorAll("mark").forEach((element) => {
    const markType = element.getAttribute("risu-mark");
    if (markType !== "quote1" && markType !== "quote2") return;
    const replacement = document.createElement("div");
    replacement.textContent = element.textContent;
    replacement.setAttribute(
      "style",
      `background: transparent; color: ${rootStyle.getPropertyValue(
        "--FontColorQuote" + markType.slice(-1),
      )};`,
    );
    element.replaceWith(replacement);
  });
  doc.querySelectorAll("p").forEach((element) => {
    element.setAttribute(
      "style",
      `color: ${rootStyle.getPropertyValue("--FontColorStandard")};`,
    );
  });
  doc.querySelectorAll("em").forEach((element) => {
    element.setAttribute(
      "style",
      `font-style: italic; color: ${rootStyle.getPropertyValue("--FontColorItalic")};`,
    );
  });
  doc.querySelectorAll("strong").forEach((element) => {
    element.setAttribute(
      "style",
      `font-weight: bold; color: ${rootStyle.getPropertyValue("--FontColorBold")};`,
    );
  });
  const italicBold = `font-weight: bold; font-style: italic; color: ${rootStyle.getPropertyValue("--FontColorItalicBold")};`;
  doc.querySelectorAll("em strong").forEach((element) => {
    element.setAttribute("style", italicBold);
  });
  doc.querySelectorAll("strong em").forEach((element) => {
    element.setAttribute("style", italicBold);
  });
}

/**
 * Inlines network images in a parsed document as JPEG data URLs.
 * 파싱된 문서의 네트워크 이미지를 JPEG 데이터 URL로 인라인함.
 *
 * @param doc - Parsed message document. 파싱된 메시지 문서.
 */
async function inlineDocumentImages(doc: Document): Promise<void> {
  const images = doc.querySelectorAll("img");
  for (const image of images) {
    image.setAttribute("alt", "from Risuai");
    image.setAttribute(
      "style",
      `
                        max-width: 100%;
                        margin: 10px 0;
                        border-radius: 8px;
                        box-shadow: rgba(0,0,0,0.1) 0px 2px 8px;
                        display: block;
                        margin-left: auto;
                        margin-right: auto;
                    `,
    );
    const source = image.getAttribute("src");
    if (!source || !isAllowedAssetUrl(source)) continue;
    const dataUrl = await fetchImageAsDataUrl(source, 0.6, "Image error:");
    if (dataUrl) {
      image.setAttribute("src", dataUrl);
    }
  }
}

/**
 * Resolves the character avatar used in rich copy.
 * 리치 복사에 사용할 캐릭터 아바타를 결정함.
 *
 * @param options - Copy options for the message. 메시지 복사 옵션.
 * @param fullCharacter - Freshly loaded character fields. 새로 불러온 캐릭터 필드.
 * @returns Avatar data URL or an empty string. 아바타 데이터 URL 또는 빈 문자열.
 */
async function resolveCharacterAvatar(
  options: CopyMessageOptions,
  fullCharacter: CharacterFields | null,
): Promise<string> {
  try {
    const iconImage = await getFileSrc(
      fullCharacter?.image ?? options.activeCharacter?.image ?? "",
      { thumbnail: true },
    );
    return (await resolveIconSource(iconImage, 0.9, "Icon error:")) ?? "";
  } catch (error) {
    console.error("Icon error:", error);
    return "";
  }
}

/**
 * Resolves the current user's avatar into a data URL.
 * 현재 사용자의 아바타를 데이터 URL로 변환함.
 *
 * @returns User avatar data URL, or an empty string. 사용자 아바타 데이터 URL 또는 빈 문자열.
 */
async function resolveUserAvatar(): Promise<string> {
  try {
    const userIcon = await getUserIcon();
    if (!userIcon) return "";
    const source = await getFileSrc(userIcon);
    return (
      (await resolveIconSource(source, 0.9, "User icon error:")) ?? ""
    );
  } catch (error) {
    console.error("User icon error:", error);
    return "";
  }
}

/**
 * Resolves the model label shown in rich copy headers.
 * 리치 복사 헤더에 표시할 모델 라벨을 결정함.
 *
 * @param options - Copy options for the message. 메시지 복사 옵션.
 * @param isUserMessage - Whether the message is from the user. 메시지가 사용자 발신인지 여부.
 * @returns Model display label. 모델 표시 라벨.
 */
function resolveModelLabel(
  options: CopyMessageOptions,
  isUserMessage: boolean,
): string {
  if (options.generationInfo) {
    return capitalize(
      getModelInfo(options.generationInfo.model ?? "").shortName ?? "",
    );
  }
  return isUserMessage ? "User" : "AI";
}

/**
 * Resolves the avatar data URL and display name used in rich copy.
 * 리치 복사에 사용할 아바타 데이터 URL과 표시 이름을 결정함.
 *
 * @param options - Copy options for the message. 메시지 복사 옵션.
 * @param fullCharacter - Freshly loaded character fields. 새로 불러온 캐릭터 필드.
 * @returns Avatar data, validity flag, display name, and model label. 아바타 데이터, 유효 여부, 표시 이름, 모델 라벨.
 */
async function resolveAvatarAndNames(
  options: CopyMessageOptions,
  fullCharacter: CharacterFields | null,
): Promise<{
  iconDataUrl: string;
  hasValidImage: boolean;
  displayName: string;
  modelInfo: string;
}> {
  const isUserMessage = options.role === "user";
  const displayName = isUserMessage ? await getUserName() : options.name;
  const modelInfo = resolveModelLabel(options, isUserMessage);
  if (isUserMessage) {
    const userAvatar = await resolveUserAvatar();
    return {
      iconDataUrl: userAvatar,
      hasValidImage: userAvatar !== "",
      displayName,
      modelInfo,
    };
  }
  const characterAvatar = await resolveCharacterAvatar(options, fullCharacter);
  return {
    iconDataUrl: characterAvatar,
    hasValidImage: characterAvatar !== "",
    displayName,
    modelInfo,
  };
}

/**
 * Builds the standalone HTML document copied to the rich clipboard.
 * 리치 클립보드에 복사할 독립형 HTML 문서를 생성함.
 *
 * @param doc - Parsed message document. 파싱된 메시지 문서.
 * @param root - Root element providing theme variables. 테마 변수를 제공하는 루트 요소.
 * @param avatar - Resolved avatar and name metadata. 결정된 아바타 및 이름 메타데이터.
 * @param isUserMessage - Whether the message is from the user. 메시지가 사용자 발신인지 여부.
 * @returns Complete rich copy HTML. 완성된 리치 복사 HTML.
 */
function buildRichCopyHtml(
  doc: Document,
  root: HTMLElement,
  avatar: {
    iconDataUrl: string;
    hasValidImage: boolean;
    displayName: string;
    modelInfo: string;
  },
  isUserMessage: boolean,
): string {
  const rootStyle = root.style;
  const imageBlock = avatar.hasValidImage
    ? `<img style="width: 80px; height: 80px; border-radius: 50%; border: 3px solid ${rootStyle.getPropertyValue("--risu-theme-darkborderc")}; margin-bottom: 0.75rem; object-fit: cover;" src="${escapeHtml(avatar.iconDataUrl)}" alt="profile">`
    : "";
  const modelBlock = isUserMessage
    ? ""
    : `<span style="display: inline-block; border-radius: 16px; font-size: 0.8rem; padding: 0.25rem 0.75rem; background: ${rootStyle.getPropertyValue("--risu-theme-darkbg")}; color: ${rootStyle.getPropertyValue("--risu-theme-textcolor")}; border: 1px solid ${rootStyle.getPropertyValue("--risu-theme-darkborderc")};">${escapeHtml(avatar.modelInfo)}</span>`;
  return `<div style="font-family: 'Segoe UI', Roboto, Arial, sans-serif; color: ${rootStyle.getPropertyValue("--risu-theme-textcolor")}; line-height: 1.6; max-width: 600px; margin: 1rem auto; background: ${rootStyle.getPropertyValue("--risu-theme-bgcolor")}; border-radius: 12px; box-shadow: 0px 4px 12px rgba(0,0,0,0.15); overflow: hidden;">
<div style="padding: 20px;">
<div style="display: flex; flex-direction: column; align-items: center; margin-bottom: 1rem; text-align: center;">
    ${imageBlock}
    <h3 style="color: ${rootStyle.getPropertyValue("--risu-theme-textcolor")}; font-weight: 600; font-size: 1.5rem; margin: 0 0 0.5rem 0;">${escapeHtml(avatar.displayName)}</h3>
    ${modelBlock}
</div>
<div style="border-top: 1px solid ${rootStyle.getPropertyValue("--risu-theme-darkborderc")}; padding-top: 1rem;">
    ${doc.body.innerHTML}
</div>
<div style="text-align: center; margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid ${rootStyle.getPropertyValue("--risu-theme-darkborderc")};">
    <span style="font-size: 0.75rem; color: ${rootStyle.getPropertyValue("--risu-theme-textcolor2")}; opacity: 0.7;">From Risuai</span>
</div>
</div>
</div>`;
}

/**
 * Attempts to copy a message as both rich HTML and plain text.
 * 메시지를 리치 HTML과 일반 텍스트 둘 다로 복사함.
 *
 * @param options - Copy options for the message. 메시지 복사 옵션.
 * @returns True when rich clipboard copying succeeded. 리치 클립보드 복사가 성공하면 true.
 */
async function copyRichMessage(options: CopyMessageOptions): Promise<boolean> {
  try {
    alertWait(m.loading());
    const fullCharacter = await loadFullCharacter();
    const root = document.documentElement;
    const parser = new DOMParser();
    const markdown = await ParseMarkdown(
      options.copyText,
      fullCharacter,
      "normal",
      options.scriptIdx,
      options.cbsConditions,
      options.chatTarget,
    );
    const sanitizedMarkdown = DOMPurify.sanitize(markdown);
    const doc = parser.parseFromString(sanitizedMarkdown, "text/html");
    applyThemeStyles(doc, root);
    await inlineDocumentImages(doc);
    const avatar = await resolveAvatarAndNames(options, fullCharacter);
    const html = buildRichCopyHtml(
      doc,
      root,
      avatar,
      options.role === "user",
    );
    await window.navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([options.copyText], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    alertNormal(m.copied());
    return true;
  } catch (error) {
    console.error(error);
    alertClear();
    return false;
  }
}

/**
 * Copies a message using the rich clipboard when available, otherwise plain text.
 * 가능하면 리치 클립보드를 사용하고 그렇지 않으면 일반 텍스트로 메시지를 복사함.
 *
 * @param options - Copy options for the message. 메시지 복사 옵션.
 */
export async function copyMessage(options: CopyMessageOptions): Promise<void> {
  const clipboardWrite: unknown = window.navigator.clipboard.write;
  if (typeof clipboardWrite === "function") {
    const copied = await copyRichMessage(options);
    if (copied) return;
  }
  await window.navigator.clipboard.writeText(options.copyText);
  options.onCopiedStatus(m.copied());
}
