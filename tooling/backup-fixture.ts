// Builder for a minimal but structurally valid `.risubackup` local-backup
// fixture used by the e2e suite.
//
// The local backup container format is a flat sequence of framed entries:
//   [u32 LE nameLength][name bytes][u32 LE dataLength][data bytes]...
// The database entry payload ("database.risudat") is the compressed RisuSave
// format: the 11-byte magic header `0 R I S U S A V E \0 8` followed by a
// zlib-deflated msgpackr payload (Packr with `useRecords: false`, exactly like
// src/ts/storage/backup/risuSave.ts and server/node/localBackupFormat.cjs).
//
// The generator runs in Node (Playwright reads the produced file), so it must
// not import app sources — it reproduces the wire format byte-for-byte instead.
// A test in e2e/local-backup.spec.ts additionally guards the format helper by
// round-tripping the decoded backup in the real app code path.
import { deflateSync } from "node:zlib";
import { Packr } from "msgpackr";
import { createBackupContainerEntryHeader } from "@risuai/backup-core/container/stream";
import { LEGACY_DATABASE_ENTRY_NAME } from "@risuai/backup-core/container/entryPolicy";
import { LEGACY_COMPRESSED_DATABASE_HEADER_BYTES } from "@risuai/backup-core/format/legacyHeaders";
import type { PromptSettings } from "@risuai/protocol/domain/promptTypes.ts";

export const COMPRESSED_HEADER = Buffer.from(
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
);

type BackupEntry = { name: string; data: Buffer };

interface FixturePersona {
  name: string;
  icon: string;
  personaPrompt: string;
  note: string;
  largePortrait: boolean;
}

interface FixtureChatMessage {
  chatId: string;
  role: string;
  data: string;
}

interface FixtureChat {
  id: string;
  name: string;
  message: FixtureChatMessage[];
  note: string;
  lastDate: number;
}

interface FixtureCharacter {
  chaId: string;
  type: string;
  name: string;
  image: string;
  firstMessage: string;
  description: string;
  personality: string;
  scenario: string;
  creatorNotes: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  alternativeGreetings: string[];
  tags: string[];
  creator: string;
  chub: { active: boolean };
  bias: number[];
  virtualMemory: { title: string; content: string }[];
  customScripts: string[];
  loreBooks: string[];
  totalChatLore: string[];
  defaultPrompt: string;
  utilityPrompt: string;
  uiDisplayName: string;
  emotionImages: string[];
  customBackground: string;
  dataSource: string;
  chats: FixtureChat[];
}

interface FixtureBotPreset {
  name: string;
  temperature: number;
}

interface FixturePromptTemplateEntry {
  name: string;
  content: string;
}

export function frameBackupEntry(entry: BackupEntry): Buffer {
  return Buffer.concat([
    Buffer.from(
      createBackupContainerEntryHeader(entry.name, entry.data.length),
    ),
    entry.data,
  ]);
}

export function encodeFixtureDatabase(database: FixtureBackupDatabase): Buffer {
  const packr = new Packr({ useRecords: false });
  const packed = packr.encode(database);
  return Buffer.concat([COMPRESSED_HEADER, deflateSync(packed)]);
}

export interface FixtureBackupDatabase {
  username?: string;
  userIcon?: string;
  customBackground?: string;
  didFirstSetup?: boolean;
  language?: string;
  personas?: FixturePersona[];
  selectedPersona?: number;
  characters?: FixtureCharacter[];
  characterOrder?: string[];
  botPresets?: FixtureBotPreset[];
  botPresetsId?: number;
  promptTemplate?: FixturePromptTemplateEntry[];
  mainPrompt?: string;
  jailbreak?: string;
  globalNote?: string;
  additionalPrompt?: string;
  supaMemoryPrompt?: string;
  emotionPrompt?: string;
  emotionPrompt2?: string;
  autoSuggestPrompt?: string;
  translatorPrompt?: string;
  instructChatTemplate?: string;
  promptSettings?: PromptSettings;
  formatVersion?: number;
}

/**
 * Builds the exact bytes of a `haejeokrisu_backup_….bin` fixture containing:
 *  - one character with one chat and two messages
 *  - essential profile-image asset entries (a tiny valid PNG) so restore
 *    exercises the asset path normalization as well
 *  - `didFirstSetup: true` so the app boots straight into the main UI after
 *    the restore + reload
 */
export interface TestLocalBackupOptions {
  characterId?: string;
  chatId?: string;
  characterName?: string;
  paddingAssetBytes?: number;
  paddingAssetKey?: string;
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const DEFAULT_CHARACTER_ID = "aaaaaaaa-1111-4222-8333-444444444444";
const DEFAULT_CHAT_ID = "bbbbbbbb-1111-4222-8333-444444444444";
const MAX_PADDING_ASSET_BYTES = 16 * 1024 * 1024;

/**
 * Validates and returns the requested padding asset byte size.
 * 요청된 패딩 자산 바이트 크기를 검증하고 반환함.
 *
 * @param paddingAssetBytes - Requested padding asset size in bytes. 요청된 패딩 자산 크기(바이트).
 * @returns Validated byte count. 검증된 바이트 수.
 */
function assertPaddingAssetSize(paddingAssetBytes: number): number {
  if (
    !Number.isSafeInteger(paddingAssetBytes) ||
    paddingAssetBytes < 0 ||
    paddingAssetBytes > MAX_PADDING_ASSET_BYTES
  ) {
    throw new TypeError(
      "Fixture padding asset size must be between 0 and 16 MiB",
    );
  }
  return paddingAssetBytes;
}

/**
 * Builds the default fixture character with one sample chat.
 * 샘플 채팅 하나를 포함한 기본 픽스처 캐릭터를 생성함.
 *
 * @param characterId - Character identifier. 캐릭터 식별자.
 * @param chatId - Chat identifier. 채팅 식별자.
 * @param characterName - Display name for the character. 캐릭터 표시 이름.
 * @returns Populated fixture character. 채워진 픽스처 캐릭터.
 */
function createFixtureCharacter(
  characterId: string,
  chatId: string,
  characterName: string,
): FixtureCharacter {
  return {
    chaId: characterId,
    type: "character",
    name: characterName,
    image: "assets/test-fixture-bot.png",
    firstMessage: "Fixture greeting",
    description: "A character created by the e2e fixture builder.",
    personality: "",
    scenario: "",
    creatorNotes: "",
    systemPrompt: "",
    postHistoryInstructions: "",
    alternativeGreetings: [],
    tags: ["e2e"],
    creator: "e2e",
    chub: { active: false },
    bias: [],
    virtualMemory: [{ title: "note", content: "" }],
    customScripts: [],
    loreBooks: [],
    totalChatLore: [],
    defaultPrompt: "",
    utilityPrompt: "",
    uiDisplayName: "",
    emotionImages: [],
    customBackground: "",
    dataSource: "e2e",
    chats: [
      {
        id: chatId,
        name: "Fixture Chat",
        message: [
          {
            chatId: "m1",
            role: "user",
            data: "Restore test message from the fixture.",
          },
          { chatId: "m2", role: "char", data: "Fixture greeting" },
        ],
        note: "",
        lastDate: Date.now(),
      },
    ],
  };
}

/**
 * Builds the deterministic database object stored in a local backup fixture.
 * 로컬 백업 픽스처에 저장할 결정적 데이터베이스 객체를 구성함.
 *
 * @param options - Optional fixture identifiers and names. 선택적 픽스처 식별자 및 이름.
 * @returns Fixture backup database payload. 픽스처 백업 데이터베이스 페이로드.
 */
function createFixtureDatabase(
  options: TestLocalBackupOptions,
): FixtureBackupDatabase {
  const characterId = options.characterId ?? DEFAULT_CHARACTER_ID;
  const chatId = options.chatId ?? DEFAULT_CHAT_ID;
  const characterName = options.characterName ?? "Fixture Bot";
  return {
    username: "Backup Tester",
    userIcon: "assets/test-user-icon.png",
    didFirstSetup: true,
    language: "en",
    personas: [
      {
        name: "Backup Tester",
        icon: "",
        personaPrompt: "",
        note: "",
        largePortrait: false,
      },
    ],
    selectedPersona: 0,
    characters: [createFixtureCharacter(characterId, chatId, characterName)],
    characterOrder: [characterId],
    botPresets: [{ name: "Fixture Preset", temperature: 0.8 }],
    botPresetsId: 0,
  };
}

/**
 * Allocates a deterministic padding buffer when a positive size is requested.
 * 양수 크기가 요청된 경우 결정적 패딩 버퍼를 할당함.
 *
 * @param paddingAssetBytes - Padding asset size in bytes. 패딩 자산 크기(바이트).
 * @returns Allocated buffer or null when zero bytes are requested. 할당된 버퍼 또는 0바이트일 때 null.
 */
function createPaddingAsset(paddingAssetBytes: number): Buffer | null {
  if (paddingAssetBytes <= 0) return null;
  const buffer = Buffer.allocUnsafe(paddingAssetBytes);
  for (let index = 0; index < buffer.length; index++) {
    buffer[index] = index % 251;
  }
  return buffer;
}

export function buildTestLocalBackup(
  options: TestLocalBackupOptions = {},
): Buffer {
  const paddingAssetBytes = assertPaddingAssetSize(
    options.paddingAssetBytes ?? 0,
  );
  const paddingAssetKey = options.paddingAssetKey ?? "assets/e2e-padding.bin";
  const database = createFixtureDatabase(options);
  const paddingAsset = createPaddingAsset(paddingAssetBytes);

  const entries: BackupEntry[] = [
    { name: "assets/test-fixture-bot.png", data: TINY_PNG },
    { name: "assets/test-user-icon.png", data: TINY_PNG },
    ...(paddingAsset ? [{ name: paddingAssetKey, data: paddingAsset }] : []),
    {
      name: LEGACY_DATABASE_ENTRY_NAME,
      data: encodeFixtureDatabase(database),
    },
  ];

  return Buffer.concat(entries.map(frameBackupEntry));
}
