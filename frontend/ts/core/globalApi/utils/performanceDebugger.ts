/**
 * A debugging class for performance measurement.
 */
export class PerformanceDebugger {
  kv: { [key: string]: number[] } = {};
  startTime = 0;
  endTime = 0;

  /**
   * Starts the timing measurement.
   */
  start() {
    this.startTime = performance.now();
  }

  /**
   * Ends the timing measurement and records the time difference.
   *
   * @param {string} key - The key to associate with the recorded time.
   */
  endAndRecord(key: string) {
    this.endTime = performance.now();
    if (!Object.hasOwn(this.kv, key)) this.kv[key] = [];

    this.kv[key].push(this.endTime - this.startTime);
  }

  /**
   * Ends the timing measurement, records the time difference, and starts a new timing measurement.
   *
   * @param {string} key - The key to associate with the recorded time.
   */
  endAndRecordAndStart(key: string) {
    this.endAndRecord(key);
    this.start();
  }

  /**
   * Logs the average time for each key to the console.
   */
  log() {
    const table: { [key: string]: number } = {};

    for (const key in this.kv) {
      table[key] =
        this.kv[key].reduce((a, b) => a + b, 0) / this.kv[key].length;
    }

    console.table(table);
  }

  combine(other: PerformanceDebugger) {
    for (const key in other.kv) {
      if (!Object.hasOwn(this.kv, key)) this.kv[key] = [];

      this.kv[key].push(...other.kv[key]);
    }
  }
}
