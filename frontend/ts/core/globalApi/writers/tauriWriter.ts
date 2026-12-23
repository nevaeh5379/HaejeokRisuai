import { writeFile } from "@tauri-apps/plugin-fs";

/**
 * A writer class for Tauri environment.
 */
export class TauriWriter {
  path: string;
  firstWrite: boolean = true;

  /**
   * Creates an instance of TauriWriter.
   *
   * @param {string} path - The file path to write to.
   */
  constructor(path: string) {
    this.path = path;
  }

  /**
   * Writes data to the file.
   *
   * @param {Uint8Array} data - The data to write.
   */
  async write(data: Uint8Array) {
    await writeFile(this.path, data, {
      append: !this.firstWrite,
    });
    this.firstWrite = false;
  }

  /**
   * Closes the writer. (No operation for TauriWriter)
   */
  async close() {
    // do nothing
  }
}
