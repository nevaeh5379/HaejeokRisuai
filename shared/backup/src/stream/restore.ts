import { PortableDatabaseStreamCollector } from "./collector.ts";
import { MANIFEST_NAME, Fragment, Manifest } from "./databaseBackup.ts";
import type { JsonObject } from "../../../protocol/json.ts";

/**
 * Target sink receiving validated streaming database fragments.
 * 검증된 스트리밍 데이터베이스 프래그먼트 수신 싱크.
 */
export interface FragmentSink {
  writeFragment(fragment: Fragment): Promise<void>;
}

/**
 * Factory port that lazily opens a streaming fragment sink.
 * 스트리밍 프래그먼트 싱크를 지연 생성하는 팩토리 포트.
 */
export interface SinkFactory<TSink extends FragmentSink> {
  createStreamSink(): Promise<TSink | null>;
}

export type StreamRestoreMode = "empty" | "sink" | "collector";

/**
 * Routes decoded portable-database stream entries to a bounded host sink when
 * one is available, otherwise to the in-memory compatibility collector.
 * Entry names and decoded payload shapes are validated before either target
 * receives data.
 * 가능 시 제한된 호스트 싱크로, 아니면 인메모리 호환 컬렉터로 스트림 엔트리 전달.
 * 대상 전달 전에 엔트리 이름과 페이로드 형태 검증.
 */
export class StreamRestore<TSink extends FragmentSink> {
  readonly #factory: SinkFactory<TSink>;
  #mode: StreamRestoreMode = "empty";
  #sink: TSink | null = null;
  #collector: PortableDatabaseStreamCollector | null = null;
  #manifest: Manifest | null = null;

  constructor(factory: SinkFactory<TSink>) {
    this.#factory = factory;
  }

  get mode(): StreamRestoreMode {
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
   * 디코딩된 스트림 엔트리 검증 및 전달.
   * 싱크 기록 시 수락된 프래그먼트 반환, 매니페스트·컬렉터는 `null` 반환.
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

  /**
   * Finalizes and returns the collected legacy database object, or `null`.
   * 수집된 레거시 데이터베이스 객체 최종 반환. 없으면 `null`.
   */
  finishCollected(): JsonObject | null {
    if (this.#mode !== "collector") return null;
    const collector: PortableDatabaseStreamCollector = this.#requireCollector();
    const database: JsonObject = collector.finish();
    this.#collector = null;
    return database;
  }

  /**
   * Clears sink, collector, and manifest state for reuse or fallback.
   * 재사용 또는 폴백을 위해 싱크·컬렉터·매니페스트 상태 초기화.
   */
  reset(): void {
    this.#mode = "empty";
    this.#sink = null;
    this.#collector = null;
    this.#manifest = null;
  }

  async #ensureTarget(): Promise<void> {
    if (this.#mode !== "empty") return;
    const sink: TSink | null = await this.#factory.createStreamSink();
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
