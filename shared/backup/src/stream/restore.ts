import {
  PortableDatabaseStreamCollector,
  type CollectedPortableDatabase,
} from "./collector.ts";
import { MANIFEST_NAME, Fragment, Manifest } from "./databaseBackup.ts";

/**
 * Target sink receiving validated streaming database fragments.
 * 검증된 스트리밍 데이터베이스 프래그먼트 수신 싱크.
 */
export interface FragmentSink {
  /**
   * Persists one validated database stream fragment.
   * 검증된 데이터베이스 스트림 프래그먼트 1개 저장.
   *
   * @param fragment - Validated portable database fragment. 검증된 포터블 데이터베이스 프래그먼트.
   */
  writeFragment(fragment: Fragment): Promise<void>;
}

/**
 * Factory port that lazily opens a streaming fragment sink.
 * 스트리밍 프래그먼트 싱크를 지연 생성하는 팩토리 포트.
 *
 * @typeParam TSink - Concrete fragment sink type. 구체 프래그먼트 싱크 타입.
 */
export interface SinkFactory<TSink extends FragmentSink> {
  /**
   * Opens a streaming sink, or returns `null` to use the compatibility collector.
   * 스트림 싱크 오픈. 호환 컬렉터 사용 시 `null` 반환.
   *
   * @returns Opened sink instance, or `null` when streaming restore is unsupported. 열린 싱크 인스턴스 또는 미지원 시 `null`.
   */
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
 * @typeParam TSink - Concrete fragment sink type. 구체 프래그먼트 싱크 타입.
 *
 * @example
 * ```ts
 * // Route stream entries to host sink or fallback collector / 싱크 또는 호환 컬렉터로 엔트리 전달
 * const streamRestore = new StreamRestore(host);
 * const fragment = await streamRestore.acceptEntry(normalizedName, decodedValue);
 * if (fragment) recordInventory(fragment.records);
 * // Finalize based on active mode / 활성 모드별 최종화
 * if (streamRestore.sink && streamRestore.manifest) {
 *   await streamRestore.sink.finish(streamRestore.manifest);
 * } else {
 *   const collectedDb = streamRestore.finishCollected();
 * }
 * ```
 */
export class StreamRestore<TSink extends FragmentSink> {
  readonly #factory: SinkFactory<TSink>;
  #mode: StreamRestoreMode = "empty";
  #sink: TSink | null = null;
  #collector: PortableDatabaseStreamCollector | null = null;
  #manifest: Manifest | null = null;

  /**
   * Creates a stream restore router backed by a lazy sink factory.
   * 지연 싱크 팩토리 기반 스트림 복원 라우터 생성.
   *
   * @param factory - Factory used on the first stream entry. 첫 스트림 엔트리에서 호출할 팩토리.
   */
  constructor(factory: SinkFactory<TSink>) {
    this.#factory = factory;
  }

  /**
   * Current routing target mode.
   * 현재 라우팅 대상 모드.
   *
   * @returns `"empty"`, `"sink"`, or `"collector"`. `"empty"`, `"sink"`, `"collector"` 중 하나.
   */
  get mode(): StreamRestoreMode {
    return this.#mode;
  }

  /**
   * Active streaming fragment sink, if opened.
   * 열려 있는 활성 스트리밍 프래그먼트 싱크.
   *
   * @returns Active sink instance or `null`. 활성 싱크 인스턴스 또는 `null`.
   */
  get sink(): TSink | null {
    return this.#sink;
  }

  /**
   * Parsed streaming manifest accepted in sink mode.
   * 싱크 모드에서 수락된 스트리밍 매니페스트.
   *
   * @returns Accepted manifest or `null`. 수락된 매니페스트 또는 `null`.
   */
  get manifest(): Manifest | null {
    return this.#manifest;
  }

  /**
   * Validates and routes a decoded streaming database entry.
   * Returns the accepted fragment when written to the streaming sink, or `null`
   * for manifests and compatibility collector entries.
   * 디코딩된 스트림 엔트리 검증 및 전달.
   * 싱크 기록 시 수락된 프래그먼트 반환, 매니페스트·컬렉터는 `null` 반환.
   *
   * @param name - Normalized streaming entry name. 정규화된 스트림 엔트리 이름.
   * @param value - Decoded JSON entry payload. 디코딩된 JSON 엔트리 페이로드.
   * @returns Accepted fragment in sink mode, otherwise `null`. 싱크 모드에서 수락된 프래그먼트, 그 외 `null`.
   * @throws Error when entry name, manifest, or fragment is invalid or manifest is duplicated. 엔트리 이름·매니페스트·프래그먼트 오류 또는 매니페스트 중복 시.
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
   *
   * @returns Collected legacy database JSON object, or `null` outside collector mode. 수집된 레거시 DB JSON 객체, 컬렉터 외 모드면 `null`.
   * @throws Error when the collector state is missing or incomplete. 컬렉터 상태 누락·불완전 시.
   */
  finishCollected(): CollectedPortableDatabase | null {
    if (this.#mode !== "collector") return null;
    const collector: PortableDatabaseStreamCollector = this.#requireCollector();
    const database: CollectedPortableDatabase = collector.finish();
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
