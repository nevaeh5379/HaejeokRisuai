import type { CbsEntry } from "../../base";
import { TriggerIdCbsFunction } from "./triggerId";
import { PreviousCharChatCbsFunction } from "./previousCharChat";
import { PreviousUserChatCbsFunction } from "./previousUserChat";
import { UserHistoryCbsFunction } from "./userHistory";
import { CharHistoryCbsFunction } from "./charHistory";
import { AuthorNoteCbsFunction } from "./authorNote";
import { ChatIndexCbsFunction } from "./chatIndex";
import { FirstMsgIndexCbsFunction } from "./firstMsgIndex";
import { RoleCbsFunction } from "./role";
import { IsFirstMsgCbsFunction } from "./isFirstMsg";
import { LastMessageCbsFunction } from "./lastMessage";
import { LastMessageIdCbsFunction } from "./lastMessageId";
import { PreviousChatLogCbsFunction } from "./previousChatLog";
import { HistoryCbsFunction } from "./history";

/**
 * Creates all chat-related CBS entries.
 * 채팅 관련 CBS 항목을 모두 생성합니다.
 *
 * @returns List of chat-related CBS entries. 채팅 관련 CBS 항목 목록입니다.
 */
export function createChatCbsEntries(): CbsEntry[] {
  return [
    new TriggerIdCbsFunction(),
    new PreviousCharChatCbsFunction(),
    new PreviousUserChatCbsFunction(),
    new UserHistoryCbsFunction(),
    new CharHistoryCbsFunction(),
    new AuthorNoteCbsFunction(),
    new ChatIndexCbsFunction(),
    new FirstMsgIndexCbsFunction(),
    new RoleCbsFunction(),
    new IsFirstMsgCbsFunction(),
    new LastMessageCbsFunction(),
    new LastMessageIdCbsFunction(),
    new PreviousChatLogCbsFunction(),
    new HistoryCbsFunction(),
  ];
}
