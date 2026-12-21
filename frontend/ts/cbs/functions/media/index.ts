import type { CbsEntry } from "../../base";
import { AssetCbsFunction } from "./asset";
import { EmotionCbsFunction } from "./emotion";
import { AudioCbsFunction } from "./audio";
import { BgCbsFunction } from "./bg";
import { BgmCbsFunction } from "./bgm";
import { VideoCbsFunction } from "./video";
import { VideoImgCbsFunction } from "./videoImg";
import { ImageCbsFunction } from "./image";
import { ImgCbsFunction } from "./img";
import { PathCbsFunction } from "./path";
import { InlayCbsFunction } from "./inlay";
import { InlayedCbsFunction } from "./inlayed";
import { InlayedDataCbsFunction } from "./inlayedData";
import { SourceCbsFunction } from "./source";

/**
 * Creates all media doc-only CBS entries.
 * 미디어 문서 전용 CBS 항목 목록을 생성함.
 *
 * @returns List of media doc-only CBS entries. 미디어 문서 전용 CBS 항목 목록.
 */
export function createMediaCbsEntries(): CbsEntry[] {
  return [
    new AssetCbsFunction(),
    new EmotionCbsFunction(),
    new AudioCbsFunction(),
    new BgCbsFunction(),
    new BgmCbsFunction(),
    new VideoCbsFunction(),
    new VideoImgCbsFunction(),
    new ImageCbsFunction(),
    new ImgCbsFunction(),
    new PathCbsFunction(),
    new InlayCbsFunction(),
    new InlayedCbsFunction(),
    new InlayedDataCbsFunction(),
    new SourceCbsFunction(),
  ];
}
