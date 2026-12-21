import { asBuffer } from "../../util/util";

export class OpfsStorage {
  opfs: FileSystemDirectoryHandle | null = null;

  async setItem(key: string, value: Uint8Array) {
    const opfs = await this.Init();
    const handle = await opfs.getFileHandle(
      Buffer.from(key, "utf-8").toString("hex"),
      {
        create: true,
      },
    );
    const stream = await handle.createWritable();
    await stream.write(asBuffer(value));
    await stream.close();
  }
  async getItem(key: string): Promise<Buffer | null> {
    try {
      const opfs = await this.Init();
      const handle = await opfs.getFileHandle(
        Buffer.from(key, "utf-8").toString("hex"),
        {
          create: false,
        },
      );
      const stream = await handle.getFile();

      return Buffer.from(await stream.arrayBuffer());
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === "NotFoundError") return null;
      }

      throw error;
    }
  }
  async keys(): Promise<string[]> {
    const opfs = await this.Init();
    const entries: string[] = [];
    for await (const entry of opfs.values()) {
      entries.push(Buffer.from(entry.name, "hex").toString("utf-8"));
    }

    return entries;
  }

  async listSyncAssetKeys(prefix = "assets/"): Promise<string[]> {
    return (await this.keys()).filter((key) => key.startsWith(prefix)).sort();
  }

  private async getFile(key: string): Promise<File> {
    const opfs = await this.Init();
    const handle = await opfs.getFileHandle(
      Buffer.from(key, "utf-8").toString("hex"),
      { create: false },
    );
    return await handle.getFile();
  }

  async getSyncAssetSize(key: string): Promise<number> {
    return (await this.getFile(key)).size;
  }

  async readSyncAssetChunk(
    key: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array> {
    const file = await this.getFile(key);
    return new Uint8Array(
      await file.slice(offset, offset + length).arrayBuffer(),
    );
  }

  async removeItem(key: string | string[]) {
    try {
      const opfs = await this.Init();
      const keys = Array.isArray(key) ? key : [key];
      for (const item of keys) {
        await opfs.removeEntry(Buffer.from(item, "utf-8").toString("hex"));
      }
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === "NotFoundError") return null;
      }

      throw error;
    }
  }

  private async Init(): Promise<FileSystemDirectoryHandle> {
    if (!this.opfs) this.opfs = await window.navigator.storage.getDirectory();
    return this.opfs;
  }

  listItem = this.keys;
}
