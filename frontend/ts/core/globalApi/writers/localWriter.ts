import { save } from "@tauri-apps/plugin-dialog";
import { v4 as uuidv4 } from "uuid";
import { createBackupContainerEntryHeader } from "@risuai/backup-core/container/stream";
import { isCapacitor, isTauri } from "../../platform";
import { getMimeType } from "../../../media/mimeType";
import { hasCompatibleServiceWorkerController } from "../../../bootstrap/serviceWorkerProtocol";
import { CapacitorFileWriter } from "../../../files/capacitorFileWriter";
import { TauriWriter } from "./tauriWriter";

/**
 * Class representing a local writer.
 */
export class LocalWriter {
  private tauriWriter: TauriWriter | null = null;
  private capacitorWriter: CapacitorFileWriter | null = null;
  private port: MessagePort | null = null;
  private bufferSize = 0;
  private buffer: Uint8Array | null = null;
  private bufferLength = 0;

  setBufferSize(size: number): void {
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new Error("Writer buffer size must be a positive integer");
    }

    if (this.bufferLength !== 0) {
      throw new Error(
        "Writer buffer size cannot be changed while data is buffered",
      );
    }

    this.bufferSize = size;
    this.buffer = null;
  }

  private async flushBuffer(): Promise<void> {
    if (!this.buffer || this.bufferLength === 0) return;

    const data =
      this.bufferLength === this.buffer.byteLength
        ? this.buffer
        : this.buffer.subarray(0, this.bufferLength);
    this.buffer = null;
    this.bufferLength = 0;

    if (this.tauriWriter) await this.tauriWriter.write(data);
    else if (this.capacitorWriter) await this.capacitorWriter.write(data);
    else if (this.port) {
      const buf = data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
      );
      this.port.postMessage(new Uint8Array(buf), [buf]);
    }
  }

  /**
   * Initializes the writer.
   *
   * @param {string} [name='Binary'] - The name of the file.
   * @param {string[]} [ext=['bin']] - The file extensions.
   * @returns {Promise<boolean>} - A promise that resolves to a boolean indicating success.
   */
  async init(name = "Binary", ext = ["bin"]): Promise<boolean> {
    const fileName = `${name}.${ext[0]}`;
    if (isTauri) {
      const filePath = await save({
        defaultPath: fileName,
        filters: [
          {
            name: name,
            extensions: ext,
          },
        ],
      });
      if (!filePath) return false;

      this.tauriWriter = new TauriWriter(filePath);
      return true;
    }

    if (isCapacitor) {
      this.capacitorWriter = await CapacitorFileWriter.open(
        fileName,
        getMimeType(fileName),
      );
      if (!this.capacitorWriter) return false;
      if (this.bufferSize === 0) this.setBufferSize(1024 * 1024);
      return true;
    }

    if (await hasCompatibleServiceWorkerController()) {
      const id = uuidv4();
      const channel = new MessageChannel();
      const controller = navigator.serviceWorker.controller;
      if (!controller) {
        throw new Error("Service Worker controller changed during download");
      }

      controller.postMessage(
        {
          type: "REGISTER_STREAM_DOWNLOAD",
          id,
          filename: fileName,
        },
        [channel.port2],
      );

      this.port = channel.port1;
      const a = document.createElement("a");
      a.href = `/sw/download?id=${id}`;
      // The service worker response supplies Content-Disposition. Setting the
      // download attribute here makes Chromium bypass the controlling worker
      // for this navigation and save the host's HTML SPA fallback instead.
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    }

    throw new Error(
      "Service Worker does not support stream downloads; reload the app and try again",
    );
  }

  supportsNativeAssetTransfer(): boolean {
    return this.capacitorWriter !== null;
  }

  async writeNativeAssets(
    keys: string[],
  ): Promise<{ written: number; missing: string[] }> {
    if (!this.capacitorWriter) {
      throw new Error("Native asset transfer is unavailable");
    }

    await this.flushBuffer();
    return await this.capacitorWriter.writeAssets(keys);
  }

  /**
   * Writes backup data to the file.
   *
   * @param {string} name - The name of the backup.
   * @param {Uint8Array} data - The data to write.
   */
  async writeBackup(name: string, data: Uint8Array): Promise<void> {
    await this.startBackup(name, data.byteLength);
    await this.write(data);
  }

  /**
   * Writes a backup entry header so its data can be streamed in chunks.
   */
  async startBackup(name: string, dataLength: number | bigint): Promise<void> {
    await this.write(createBackupContainerEntryHeader(name, dataLength));
  }

  /**
   * Writes data to the file.
   *
   * @param {Uint8Array} data - The data to write.
   */
  async write(data: Uint8Array): Promise<void> {
    if (this.bufferSize === 0) {
      if (this.tauriWriter) await this.tauriWriter.write(data);
      else if (this.capacitorWriter) await this.capacitorWriter.write(data);
      else if (this.port) {
        const buf = data.buffer.slice(
          data.byteOffset,
          data.byteOffset + data.byteLength,
        );
        this.port.postMessage(new Uint8Array(buf), [buf]);
      }
      return;
    }

    let offset = 0;
    while (offset < data.byteLength) {
      if (!this.buffer) this.buffer = new Uint8Array(this.bufferSize);

      const writableLength = Math.min(
        this.bufferSize - this.bufferLength,
        data.byteLength - offset,
      );
      this.buffer.set(
        data.subarray(offset, offset + writableLength),
        this.bufferLength,
      );
      this.bufferLength += writableLength;
      offset += writableLength;

      if (this.bufferLength === this.bufferSize) await this.flushBuffer();
    }
  }

  /**
   * Closes the writer.
   */
  async close(): Promise<void> {
    await this.flushBuffer();
    if (this.tauriWriter) {
      await this.tauriWriter.close();
      this.tauriWriter = null;
    }
    if (this.capacitorWriter) {
      await this.capacitorWriter.close();
      this.capacitorWriter = null;
    }
    if (this.port) {
      this.port.postMessage({ done: true });
      this.port.close();
      this.port = null;
    }
  }
}
