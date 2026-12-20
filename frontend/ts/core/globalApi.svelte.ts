export { downloadFile } from "../files/downloadFile";
export { saving } from "./stores.svelte";

export { forageStorage } from "./globalApi/storage";

export {
  trackObjectUrl,
  untrackObjectUrl,
  isLiveObjectUrl,
  getBlobUrlRev,
  onBlobUrlsRevoked,
} from "./globalApi/media/blobUrls";

export {
  thumbnailBatchLoader,
  preloadThumbnails,
  preloadThumbnailsDecoded,
  getPreparedNativeThumbnailSrc,
  prepareNativeThumbnails,
  invalidateThumbnailCache,
} from "./globalApi/media/thumbnails";

export {
  getFileSrc,
  readImage,
  saveAsset,
  loadAsset,
  setUsingSw,
} from "./globalApi/media/assets";

export type { GlobalFetchArgs } from "./globalApi/network/shared";
export { textifyReadableStream } from "./globalApi/network/shared";

export {
  getFetchData,
  addFetchLog,
  getRequestLog,
  getFetchLogs,
} from "./globalApi/network/fetchLog";

export { globalFetch } from "./globalApi/network/globalFetch";
export { fetchNative } from "./globalApi/network/fetchNative";

export { AppendableBuffer } from "./globalApi/writers/appendableBuffer";
export { TauriWriter } from "./globalApi/writers/tauriWriter";
export { LocalWriter } from "./globalApi/writers/localWriter";
export { VirtualWriter } from "./globalApi/writers/virtualWriter";
export { BlankWriter } from "./globalApi/writers/blankWriter";

export { getDbBackups, loadInternalBackup } from "./globalApi/database/backup";
export {
  getUncleanables,
  getUncleanablesSync,
  replaceDbResources,
} from "./globalApi/database/resources";

export {
  chatFoldedState,
  chatFoldedStateMessageIndex,
  foldChatToMessage,
  changeChatTo,
  createChatCopyName,
} from "./globalApi/chat/chatState.svelte";

export { openURL, toggleFullscreen } from "./globalApi/utils/window";
export {
  aiLawApplies,
  aiWatermarkingLawApplies,
} from "./globalApi/utils/aiLaw";
export { PerformanceDebugger } from "./globalApi/utils/performanceDebugger";
export {
  getBasename,
  trimNonLatin,
  getLanguageCodes,
  getVersionString,
  toGetter,
} from "./globalApi/utils/misc";
