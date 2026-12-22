import { PortableDatabaseStreamCollector } from "./collector.ts";
import { MANIFEST_NAME, Fragment, Manifest } from "./databaseBackup.ts";
import type { JsonObject } from "../../../protocol/json.ts";

export interface PortableDatabaseStreamFragmentSink {
  writeFragment(fragment: Fragment): Promise<void>;
}

export interface PortableDatabaseStreamSinkFactory<
  TSink extends PortableDatabaseStreamFragmentSink,
> {
  createStreamSink(): Promise<TSink | null>;
}

export type PortableDatabaseStreamRestoreMode = "empty" | "sink" | "collector";

/**
 * Routes decoded portable-database stream entries to a bounded host sink when
 * one is available, otherwise to the in-memory compatibility collector.
 * Entry names and decoded payload shapes are validated before either target
 * receives data.
 */
export class PortableDatabaseStreamRestoreCoordinator<
  TSink extends PortableDatabaseStreamFragmentSink,
> {
  readonly #sinkFactory: PortableDatabaseStreamSinkFactory<TSink>;
  #mode: PortableDatabaseStreamRestoreMode = "empty";
  #sink: TSink | null = null;
  #collector: PortableDatabaseStreamCollector | null = null;
  #manifest: Manifest | null = null;

  constructor(sinkFactory: PortableDatabaseStreamSinkFactory<TSink>) {
    this.#sinkFactory = sinkFactory;
  }

  get mode(): PortableDatabaseStreamRestoreMode {
    return this.#mode;
  }

  get sink(): TSink | null {
    return this.#sink;
  }

  get manifest(): Manifest | null {
    return this.#manifest;
  }

  /**
   * Validates and routes a decoded streaming database entry.
   * Returns the accepted fragment when written to the streaming sink, or `null`
   * for manifests and compatibility collector entries.
   * 디코딩된 스트리밍 데이터베이스 엔트리를 검증하고 전달합니다.
   * 스트리밍 싱크에 기록된 경우 수락된 프래그먼트를 반환하며, 매니페스트나
   * 호환성 컬렉터 엔트리의 경우 `null`을 반환합니다.
   */
  async acceptEntry(name: string, value: unknown): Promise<Fragment | null> {
    if (name === MANIFEST_NAME) {
      await this.#acceptManifest(value);
      return null;
    }

    const expectedIndex: number | null = Fragment.parseName(name);
    if (expectedIndex === null) {
      throw new Error(`Invalid streaming database entry name: ${name}`);
    }

    const fragment: Fragment | null = Fragment.read(value, { expectedIndex });
    if (!fragment) {
      throw new Error(`Invalid streaming database fragment: ${name}`);
    }

    await this.#ensureTarget();
    if (this.#mode === "sink") {
      await this.#requireSink().writeFragment(fragment);
      return fragment;
    }
    this.#requireCollector().addFragment(fragment);
    return null;
  }

  async #acceptManifest(value: unknown): Promise<void> {
    const manifest: Manifest | null = Manifest.read(value);
    if (!manifest) throw new Error("Unsupported streaming database manifest");

    await this.#ensureTarget();
    if (this.#mode === "sink") {
      if (this.#manifest) {
        throw new Error("Duplicate streaming database manifest");
      }

      this.#manifest = manifest;
      return;
    }
    this.#requireCollector().setManifest(manifest);
  }

  finishCollected(): JsonObject | null {
    if (this.#mode !== "collector") return null;
    const collector: PortableDatabaseStreamCollector = this.#requireCollector();
    const database: JsonObject = collector.finish();
    this.#collector = null;
    return database;
  }

  reset(): void {
    this.#mode = "empty";
    this.#sink = null;
    this.#collector = null;
    this.#manifest = null;
  }

  async #ensureTarget(): Promise<void> {
    if (this.#mode !== "empty") return;
    const sink: TSink | null = await this.#sinkFactory.createStreamSink();
    if (sink) {
      this.#sink = sink;
      this.#mode = "sink";
      return;
    }
    this.#collector = new PortableDatabaseStreamCollector();
    this.#mode = "collector";
  }

  #requireSink(): TSink {
    if (!this.#sink) {
      throw new Error("Streaming database sink is not initialized");
    }

    return this.#sink;
  }

  #requireCollector(): PortableDatabaseStreamCollector {
    if (!this.#collector) {
      throw new Error("Streaming database collector is not initialized");
    }

    return this.#collector;
  }
}
