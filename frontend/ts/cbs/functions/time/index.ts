import type { CbsEntry } from "../../base";
import { MessageTimeCbsFunction } from "./messageTime";
import { MessageDateCbsFunction } from "./messageDate";
import { MessageUnixTimeArrayCbsFunction } from "./messageUnixTimeArray";
import { UnixTimeCbsFunction } from "./unixTime";
import { IsoTimeCbsFunction } from "./isoTime";
import { IsoDateCbsFunction } from "./isoDate";
import { MessageIdleDurationCbsFunction } from "./messageIdleDuration";
import { IdleDurationCbsFunction } from "./idleDuration";
import { DateCbsFunction } from "./date";
import { TimeCbsFunction } from "./time";

/**
 * Creates all date and time CBS entries.
 * 날짜·시간 CBS 항목을 모두 생성합니다.
 *
 * @returns List of date and time CBS entries. 날짜·시간 CBS 항목 목록입니다.
 */
export function createTimeCbsEntries(): CbsEntry[] {
  return [
    new MessageTimeCbsFunction(),
    new MessageDateCbsFunction(),
    new MessageUnixTimeArrayCbsFunction(),
    new UnixTimeCbsFunction(),
    new IsoTimeCbsFunction(),
    new IsoDateCbsFunction(),
    new MessageIdleDurationCbsFunction(),
    new IdleDurationCbsFunction(),
    new DateCbsFunction(),
    new TimeCbsFunction(),
  ];
}
