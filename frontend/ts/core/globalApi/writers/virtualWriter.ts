import { AppendableBuffer } from "./appendableBuffer";

/**
 * Class representing a virtual writer.
 */
export class VirtualWriter {
  buf = new AppendableBuffer();

  /**
   * Writes data to the buffer.
   *
   * @param {Uint8Array} data - The data to write.
   */
  write(data: Uint8Array): void {
    this.buf.append(data);
  }

  /**
   * Closes the writer. (No operation for VirtualWriter)
   */
  close(): void {
    // do nothing
  }
}
