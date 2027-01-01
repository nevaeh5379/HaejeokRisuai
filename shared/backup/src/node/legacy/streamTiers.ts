import { once } from "node:events";
import {
  createReadStream,
  createWriteStream,
  promises as fs,
  type WriteStream,
} from "node:fs";
import { join } from "node:path";
import type { BackupRecordEncoder } from "../../boundaries/nodeBackup.ts";
import type { LegacyBackupSqlRecord } from "../../format/legacyRecords.ts";

export type ByteSink = (bytes: Uint8Array) => void | Promise<void>;

export async function writeToStream(
  stream: WriteStream,
  bytes: Uint8Array | string,
): Promise<void> {
  if (!stream.write(bytes)) await once(stream, "drain");
}

export class RecordTierWriter {
  private readonly rootPath: string;
  private readonly characterPath: string;
  private readonly chatPath: string;
  private readonly messagePath: string;
  private readonly root: WriteStream;
  private readonly characters: WriteStream;
  private readonly chats: WriteStream;
  private readonly messages: WriteStream;
  private readonly done: Promise<void>[];
  recordCount = 0;

  private readonly directory: string;
  private readonly outputPath: string;
  private readonly encodeRecord: BackupRecordEncoder;
  constructor(
    directory: string,
    outputPath: string,
    encodeRecord: BackupRecordEncoder,
  ) {
    this.directory = directory;
    this.outputPath = outputPath;
    this.encodeRecord = encodeRecord;
    this.rootPath = join(directory, "legacy-root.ndjson");
    this.characterPath = join(directory, "legacy-characters.ndjson");
    this.chatPath = join(directory, "legacy-chats.ndjson");
    this.messagePath = join(directory, "legacy-messages.ndjson");
    this.root = createWriteStream(this.rootPath, { flags: "wx", mode: 0o600 });
    this.characters = createWriteStream(this.characterPath, {
      flags: "wx",
      mode: 0o600,
    });
    this.chats = createWriteStream(this.chatPath, { flags: "wx", mode: 0o600 });
    this.messages = createWriteStream(this.messagePath, {
      flags: "wx",
      mode: 0o600,
    });
    this.done = [this.root, this.characters, this.chats, this.messages].map(
      (stream) =>
        new Promise<void>((resolveDone, rejectDone) => {
          stream.once("finish", resolveDone);
          stream.once("close", resolveDone);
          stream.once("error", rejectDone);
        }),
    );
  }

  private streamFor(
    tier: "root" | "character" | "chat" | "message",
  ): WriteStream {
    switch (tier) {
      case "root":
        return this.root;
      case "character":
        return this.characters;
      case "chat":
        return this.chats;
      case "message":
        return this.messages;
    }
  }

  encode(record: LegacyBackupSqlRecord): ReturnType<BackupRecordEncoder> {
    return this.encodeRecord(record);
  }

  async write(
    tier: "root" | "character" | "chat" | "message",
    record: LegacyBackupSqlRecord,
  ): Promise<void> {
    const line = `${JSON.stringify(this.encode(record))}\n`;
    await writeToStream(this.streamFor(tier), line);
    this.recordCount++;
  }

  async appendRawMessageFile(path: string): Promise<void> {
    const chunks: AsyncIterable<Uint8Array> = createReadStream(path);
    for await (const chunk of chunks) {
      await writeToStream(this.messages, chunk);
    }
  }

  async closeAndMerge(): Promise<void> {
    this.root.end();
    this.characters.end();
    this.chats.end();
    this.messages.end();
    await Promise.all(this.done);

    const output = createWriteStream(this.outputPath, {
      flags: "wx",
      mode: 0o600,
    });
    const outputDone = new Promise<void>((resolveDone, rejectDone) => {
      output.once("finish", resolveDone);
      output.once("error", rejectDone);
    });
    try {
      for (const path of [
        this.rootPath,
        this.characterPath,
        this.chatPath,
        this.messagePath,
      ]) {
        const chunks: AsyncIterable<Uint8Array> = createReadStream(path);
        for await (const chunk of chunks) {
          await writeToStream(output, chunk);
        }
      }

      output.end();
      await outputDone;
    } catch (error) {
      output.destroy();
      await fs.rm(this.outputPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async cleanup(): Promise<void> {
    for (const stream of [
      this.root,
      this.characters,
      this.chats,
      this.messages,
    ]) {
      if (!stream.destroyed) stream.destroy();
    }

    await Promise.allSettled(this.done);
    await Promise.all(
      [this.rootPath, this.characterPath, this.chatPath, this.messagePath].map(
        (path) => fs.rm(path, { force: true }).catch(() => {}),
      ),
    );
  }
}