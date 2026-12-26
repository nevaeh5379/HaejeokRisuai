import type { IPluginStorage, ISqlStorage } from "./sqlStorage.ts";
import {
  bindCharacterDomain,
  bindChatDomain,
  bindGroupDomain,
  bindMessageDomain,
  bindModuleDomain,
  bindPersonaDomain,
  bindPresetDomain,
  bindSettingDomain,
} from "./bindDomains.ts";
import {
  bindAuthorNoteDomain,
  bindBranchDomain,
  bindLorebookDomain,
  bindPluginCustomStorageDomain,
  bindPluginDomain,
  bindPromptDomain,
  bindScriptDomain,
} from "./bindExtraDomains.ts";

/**
 * Constructor registry for a SQL storage driver's domain classes.
 * SQL 스토리지 드라이버의 도메인 클래스 생성자 레지스트리.
 */
export interface SqlStorageDomainConstructors<
  TContext,
  TChatReaders,
  TRestoreOps,
> {
  readonly ChatReaders: new (ctx: TContext) => TChatReaders;
  readonly TableStorage: new (ctx: TContext) => ISqlStorage["table"];
  readonly StatsStorage: new (ctx: TContext) => ISqlStorage["stats"];
  readonly RevisionStorage: new (ctx: TContext) => ISqlStorage["revision"];
  readonly ChatStorage: new (
    ctx: TContext,
    readers: TChatReaders,
  ) => ISqlStorage["chat"];
  readonly MessageStorage: new (ctx: TContext) => ISqlStorage["message"];
  readonly BranchStorage: new (ctx: TContext) => ISqlStorage["branch"];
  readonly PluginStorage: new (ctx: TContext) => IPluginStorage;
  readonly CharacterStorage: new (ctx: TContext) => ISqlStorage["character"];
  readonly GroupStorage: new (ctx: TContext) => ISqlStorage["group"];
  readonly AuthorNoteStorage: new (ctx: TContext) => ISqlStorage["authorNote"];
  readonly PersonaStorage: new (ctx: TContext) => ISqlStorage["persona"];
  readonly PresetStorage: new (ctx: TContext) => ISqlStorage["preset"];
  readonly LorebookStorage: new (ctx: TContext) => ISqlStorage["lorebook"];
  readonly ModuleStorage: new (ctx: TContext) => ISqlStorage["module"];
  readonly PromptStorage: new (ctx: TContext) => ISqlStorage["prompt"];
  readonly ScriptStorage: new (ctx: TContext) => ISqlStorage["script"];
  readonly PluginCustomStorage: new (
    ctx: TContext,
  ) => ISqlStorage["pluginCustomStorage"];
  readonly SettingStorage: new (ctx: TContext) => ISqlStorage["setting"];
  readonly ColdStorage: new (ctx: TContext) => ISqlStorage["coldStorage"];
  readonly RestoreStorage: new (
    getOps: () => TRestoreOps,
  ) => ISqlStorage["restore"];
  readonly AssetCatalogStorage: new (
    ctx: TContext,
  ) => ISqlStorage["assetCatalog"];
}

/**
 * Bound domain facade map attached to `ISqlStorage` driver instances.
 * `ISqlStorage` 드라이버 인스턴스에 부착되는 바인딩된 도메인 파사드 맵.
 */
export type SqlStorageDomainSet = Pick<
  ISqlStorage,
  | "table"
  | "stats"
  | "revision"
  | "chat"
  | "message"
  | "branch"
  | "character"
  | "group"
  | "authorNote"
  | "persona"
  | "preset"
  | "lorebook"
  | "module"
  | "prompt"
  | "script"
  | "pluginCustomStorage"
  | "setting"
  | "coldStorage"
  | "restore"
  | "assetCatalog"
> & { readonly plugin: IPluginStorage };

/**
 * Instantiates every SQL storage domain and binds wrapper-spread domains into
 * own-property plain objects.
 * 모든 SQL 스토리지 도메인을 생성하고 래퍼 스프레드 대상 도메인을 자체 속성 일반 객체로 바인딩한다.
 *
 * @param domainContext - Driver domain context passed to each domain constructor. 각 도메인 생성자에 전달할 드라이버 도메인 컨텍스트.
 * @param getRestoreOps - Lazy restore operations provider for `RestoreStorage`. `RestoreStorage`에 전달할 지연 복원 작업 제공자.
 * @param ctors - Driver-specific domain class constructors. 드라이버별 도메인 클래스 생성자 모음.
 * @returns Fully bound domain set ready for assignment on a storage instance. 스토리지 인스턴스에 할당할 바인딩 완료 도메인 세트.
 */
export function createBoundSqlStorageDomains<
  TContext,
  TChatReaders,
  TRestoreOps,
>(
  domainContext: TContext,
  getRestoreOps: () => TRestoreOps,
  ctors: SqlStorageDomainConstructors<TContext, TChatReaders, TRestoreOps>,
): SqlStorageDomainSet {
  const chatReaders = new ctors.ChatReaders(domainContext);
  return {
    table: new ctors.TableStorage(domainContext),
    stats: new ctors.StatsStorage(domainContext),
    revision: new ctors.RevisionStorage(domainContext),
    chat: bindChatDomain(new ctors.ChatStorage(domainContext, chatReaders)),
    message: bindMessageDomain(new ctors.MessageStorage(domainContext)),
    branch: bindBranchDomain(new ctors.BranchStorage(domainContext)),
    plugin: bindPluginDomain(new ctors.PluginStorage(domainContext)),
    character: bindCharacterDomain(new ctors.CharacterStorage(domainContext)),
    group: bindGroupDomain(new ctors.GroupStorage(domainContext)),
    authorNote: bindAuthorNoteDomain(
      new ctors.AuthorNoteStorage(domainContext),
    ),
    persona: bindPersonaDomain(new ctors.PersonaStorage(domainContext)),
    preset: bindPresetDomain(new ctors.PresetStorage(domainContext)),
    lorebook: bindLorebookDomain(new ctors.LorebookStorage(domainContext)),
    module: bindModuleDomain(new ctors.ModuleStorage(domainContext)),
    prompt: bindPromptDomain(new ctors.PromptStorage(domainContext)),
    script: bindScriptDomain(new ctors.ScriptStorage(domainContext)),
    pluginCustomStorage: bindPluginCustomStorageDomain(
      new ctors.PluginCustomStorage(domainContext),
    ),
    setting: bindSettingDomain(new ctors.SettingStorage(domainContext)),
    coldStorage: new ctors.ColdStorage(domainContext),
    restore: new ctors.RestoreStorage(getRestoreOps),
    assetCatalog: new ctors.AssetCatalogStorage(domainContext),
  };
}

/**
 * Shared base class declaring and assigning all `ISqlStorage` domain facades
 * for relational SQL drivers.
 * 관계형 SQL 드라이버의 모든 `ISqlStorage` 도메인 파사드를 선언하고 할당하는 공용 기반 클래스.
 */
export abstract class SqlDomainStorageBase<TRestoreOps = unknown> {
  protected currentRevision = 0;

  readonly table: ISqlStorage["table"];
  readonly stats: ISqlStorage["stats"];
  readonly revision: ISqlStorage["revision"];
  readonly chat: ISqlStorage["chat"];
  readonly message: ISqlStorage["message"];
  readonly branch: ISqlStorage["branch"];
  readonly plugin: IPluginStorage;
  readonly character: ISqlStorage["character"];
  readonly group: ISqlStorage["group"];
  readonly authorNote: ISqlStorage["authorNote"];
  readonly persona: ISqlStorage["persona"];
  readonly preset: ISqlStorage["preset"];
  readonly lorebook: ISqlStorage["lorebook"];
  readonly module: ISqlStorage["module"];
  readonly prompt: ISqlStorage["prompt"];
  readonly script: ISqlStorage["script"];
  readonly pluginCustomStorage: ISqlStorage["pluginCustomStorage"];
  readonly setting: ISqlStorage["setting"];
  readonly coldStorage: ISqlStorage["coldStorage"];
  readonly restore: ISqlStorage["restore"];
  readonly assetCatalog: ISqlStorage["assetCatalog"];

  /**
   * Builds and assigns all bound domain facades onto the storage instance.
   * 바인딩된 모든 도메인 파사드를 생성해 스토리지 인스턴스에 할당한다.
   *
   * @param buildDomains - Factory receiving non-nullable revision and restore callbacks. 널 불가 리비전·복원 콜백을 받는 도메인 팩토리.
   */
  protected constructor(
    buildDomains: (
      setCurrentRevision: (revision: number) => void,
      getRestoreOps: () => TRestoreOps,
    ) => SqlStorageDomainSet,
  ) {
    const domains = buildDomains(
      (revision) => this.setCurrentRevision(revision),
      () => this.restoreOps(),
    );
    this.table = domains.table;
    this.stats = domains.stats;
    this.revision = domains.revision;
    this.chat = domains.chat;
    this.message = domains.message;
    this.branch = domains.branch;
    this.plugin = domains.plugin;
    this.character = domains.character;
    this.group = domains.group;
    this.authorNote = domains.authorNote;
    this.persona = domains.persona;
    this.preset = domains.preset;
    this.lorebook = domains.lorebook;
    this.module = domains.module;
    this.prompt = domains.prompt;
    this.script = domains.script;
    this.pluginCustomStorage = domains.pluginCustomStorage;
    this.setting = domains.setting;
    this.coldStorage = domains.coldStorage;
    this.restore = domains.restore;
    this.assetCatalog = domains.assetCatalog;
  }

  /**
   * Lazily provides driver-specific restore queue operations.
   * 드라이버별 복원 큐 작업을 지연 제공한다.
   */
  protected abstract restoreOps(): TRestoreOps;

  /**
   * Updates the tracked storage revision when given a valid non-negative number.
   * 유효한 0 이상 숫자가 주어지면 추적 중인 스토리지 리비전을 갱신한다.
   *
   * @param revision - New revision number. 새 리비전 번호.
   */
  protected readonly setCurrentRevision = (revision: number): void => {
    if (Number.isFinite(revision) && revision >= 0) {
      this.currentRevision = revision;
    }
  };
}
