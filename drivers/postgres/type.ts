import type { CharacterTables } from "../../shared/protocol/tables/character.ts";
import type { ChatTables } from "../../shared/protocol/tables/chat.ts";
import type { ColdTables } from "../../shared/protocol/tables/cold.ts";
import type { SystemTables } from "../../shared/protocol/tables/system.ts";

export type PostgresDatabase = CharacterTables &
  SystemTables &
  ChatTables &
  ColdTables;
