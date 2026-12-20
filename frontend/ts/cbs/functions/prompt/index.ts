import type { CbsEntry } from "../../base";
import { MainPromptCbsFunction } from "./mainPrompt";
import { LorebookCbsFunction } from "./lorebook";
import { JbCbsFunction } from "./jb";
import { GlobalNoteCbsFunction } from "./globalNote";
import { ModelCbsFunction } from "./model";
import { AxModelCbsFunction } from "./axModel";
import { JbToggledCbsFunction } from "./jbToggled";
import { MaxContextCbsFunction } from "./maxContext";
import { ReturnValueCbsFunction } from "./returnValue";
import { ButtonCbsFunction } from "./button";
import { RisuCbsFunction } from "./risu";
import { FileCbsFunction } from "./file";
import { PrefillSupportedCbsFunction } from "./prefillSupported";
import { ScreenWidthCbsFunction } from "./screenWidth";
import { ScreenHeightCbsFunction } from "./screenHeight";
import { ModuleEnabledCbsFunction } from "./moduleEnabled";
import { ModuleAssetListCbsFunction } from "./moduleAssetList";
import { MetadataCbsFunction } from "./metadata";
import { IsErrorCbsFunction } from "./isError";
import { HiddenKeyCbsFunction } from "./hiddenKey";
import { CommentCbsFunction } from "./comment";
import { BkspcCbsFunction } from "./bkspc";
import { EraseCbsFunction } from "./erase";
import { DeclareCbsFunction } from "./declare";
import { InternalCallCbsFunction } from "./internalCall";

/**
 * Creates all prompt and system CBS entries.
 * 프롬프트·시스템 CBS 항목을 모두 생성합니다.
 *
 * @returns List of prompt and system CBS entries. 프롬프트·시스템 CBS 항목 목록입니다.
 */
export function createPromptCbsEntries(): CbsEntry[] {
  return [
    new MainPromptCbsFunction(),
    new LorebookCbsFunction(),
    new JbCbsFunction(),
    new GlobalNoteCbsFunction(),
    new ModelCbsFunction(),
    new AxModelCbsFunction(),
    new JbToggledCbsFunction(),
    new MaxContextCbsFunction(),
    new ReturnValueCbsFunction(),
    new ButtonCbsFunction(),
    new RisuCbsFunction(),
    new FileCbsFunction(),
    new PrefillSupportedCbsFunction(),
    new ScreenWidthCbsFunction(),
    new ScreenHeightCbsFunction(),
    new ModuleEnabledCbsFunction(),
    new ModuleAssetListCbsFunction(),
    new MetadataCbsFunction(),
    new IsErrorCbsFunction(),
    new HiddenKeyCbsFunction(),
    new CommentCbsFunction(),
    new BkspcCbsFunction(),
    new EraseCbsFunction(),
    new DeclareCbsFunction(),
    new InternalCallCbsFunction(),
  ];
}
