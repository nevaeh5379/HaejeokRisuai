/**
 * A class that provides a blank writer implementation.
 *
 * This class is used to provide a no-op implementation of a writer, making it compatible with other writer interfaces.
 */
export class BlankWriter {
  constructor() {}

  /**
   * Initializes the writer.
   *
   * This method does nothing and is provided for compatibility with other writer interfaces.
   */
  async init() {
    //do nothing, just to make compatible with other writer
  }

  /**
   * Writes data to the writer.
   *
   * This method does nothing and is provided for compatibility with other writer interfaces.
   *
   * @param {string} key - The key associated with the data.
   * @param {Uint8Array|string} data - The data to be written.
   */
  async write(key: string, data: Uint8Array | string) {
    //do nothing, just to make compatible with other writer
    await Promise.resolve(void [key, data]);
  }

  /**
   * Ends the writing process.
   *
   * This method does nothing and is provided for compatibility with other writer interfaces.
   */
  async end() {
    //do nothing, just to make compatible with other writer
  }
}
