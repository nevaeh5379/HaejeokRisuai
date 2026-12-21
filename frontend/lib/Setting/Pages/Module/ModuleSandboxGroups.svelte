<script lang="ts">
  import * as m from "src/paraglide/messages";
  import ModelList from "src/lib/UI/ModelList.svelte";
  import { alertConfirm, alertInput } from "src/ts/gui/alert";
  import type { ModuleSandboxGroup, ModuleSandboxMember } from "@risuai/protocol/domain/modules.ts";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
  import { v4 } from "uuid";

  type Position = { x: number; y: number };
  type DragState = {
    groupId: string;
    pointerId: number;
    startX: number;
    startY: number;
    origin: Position;
  };

  const MODULE_CATALOG_KEYS = [
    "name",
    "description",
    "namespace",
    "folderId",
    "hideIcon",
    "icon",
    "mcp",
    "subModel",
    "lowLevelAccess",
    "subModelRequestRules",
  ] as const;

  async function loadModuleCatalog(sql: ISqlStorage) {
    const total = await sql.module.count();
    if (total === 0) return [];
    return sql.module.list({ offset: 0, limit: total }, ...MODULE_CATALOG_KEYS);
  }

  const sandboxQuery = createSqlQuery({
    domains: ["module"],
    query: async () => {
      trackSettingKeys(["moduleSandboxGroups"]);
      const sql = await getSqlStorage();
      const [groups, catalog] = await Promise.all([
        sql.setting.get("moduleSandboxGroups"),
        loadModuleCatalog(sql),
      ]);
      return { groups: groups ?? [], modules: catalog };
    },
  });

  let groups = $derived(sandboxQuery.data?.groups ?? []);
  let modules = $derived(sandboxQuery.data?.modules ?? []);
  let positions = $state<Record<string, Position>>({});
  let moduleChoice = $state<Record<string, string>>({});
  let dragging = $state<DragState | null>(null);

  /**
   * Reads the current module sandbox groups from root settings.
   * 루트 설정에서 현재 모듈 샌드박스 그룹 목록을 읽습니다.
   *
   * @returns Stored sandbox groups. 저장된 샌드박스 그룹 목록입니다.
   */
  async function readSandboxGroups(): Promise<ModuleSandboxGroup[]> {
    const sql = await getSqlStorage();
    return (await sql.setting.get("moduleSandboxGroups")) ?? [];
  }

  /**
   * Writes the complete module sandbox group list to root settings.
   * 전체 모듈 샌드박스 그룹 목록을 루트 설정에 저장합니다.
   *
   * @param next - Sandbox groups to persist. 저장할 샌드박스 그룹 목록입니다.
   */
  async function writeSandboxGroups(next: ModuleSandboxGroup[]): Promise<void> {
    const sql = await getSqlStorage();
    await sql.setting.set("moduleSandboxGroups", next);
  }

  /**
   * Appends a new sandbox group with a stable ID and optional canvas position.
   * 안정적인 ID와 선택적 캔버스 위치로 새 샌드박스 그룹을 추가합니다.
   *
   * @param name - Display name of the group. 그룹 표시 이름입니다.
   * @param position - Optional initial canvas position. 선택적 초기 캔버스 위치입니다.
   * @returns Newly created sandbox group. 새로 생성된 샌드박스 그룹입니다.
   */
  async function addModuleSandboxGroup(
    name: string,
    position?: Position,
  ): Promise<ModuleSandboxGroup> {
    const current = await readSandboxGroups();
    const group: ModuleSandboxGroup = {
      id: v4(),
      name,
      members: [],
      ...(position ? { position } : {}),
    };
    await writeSandboxGroups([...current, group]);
    return group;
  }

  /**
   * Applies a partial update to one existing sandbox group.
   * 기존 샌드박스 그룹 하나에 부분 업데이트를 적용합니다.
   *
   * @param id - Sandbox group ID to update. 갱신할 샌드박스 그룹 ID입니다.
   * @param patch - Group fields to merge. 병합할 그룹 필드입니다.
   */
  async function updateModuleSandboxGroup(
    id: string,
    patch: Partial<Omit<ModuleSandboxGroup, "id">>,
  ): Promise<void> {
    const current = await readSandboxGroups();
    await writeSandboxGroups(
      current.map((group) => (group.id === id ? { ...group, ...patch } : group)),
    );
  }

  /**
   * Deletes one sandbox group from root settings.
   * 루트 설정에서 샌드박스 그룹 하나를 삭제합니다.
   *
   * @param id - Sandbox group ID to remove. 제거할 샌드박스 그룹 ID입니다.
   */
  async function removeModuleSandboxGroup(id: string): Promise<void> {
    const current = await readSandboxGroups();
    await writeSandboxGroups(current.filter((group) => group.id !== id));
  }

  /**
   * Adds a module placement with a fresh instance ID to a sandbox group.
   * 샌드박스 그룹에 새 인스턴스 ID를 가진 모듈 배치를 추가합니다.
   *
   * @param groupId - Target sandbox group ID. 대상 샌드박스 그룹 ID입니다.
   * @param moduleId - Module definition ID to add. 추가할 모듈 정의 ID입니다.
   */
  async function addModuleToSandbox(
    groupId: string,
    moduleId: string,
  ): Promise<void> {
    const current = await readSandboxGroups();
    await writeSandboxGroups(
      current.map((group) => {
        if (group.id !== groupId) return group;
        if (group.members.some((member) => member.moduleId === moduleId)) {
          return group;
        }
        const member: ModuleSandboxMember = {
          instanceId: v4(),
          moduleId,
        };
        return { ...group, members: [...group.members, member] };
      }),
    );
  }

  /**
   * Removes one module placement from a sandbox group by instance ID.
   * 인스턴스 ID로 샌드박스 그룹에서 모듈 배치 하나를 제거합니다.
   *
   * @param groupId - Target sandbox group ID. 대상 샌드박스 그룹 ID입니다.
   * @param instanceId - Placement instance ID to remove. 제거할 배치 인스턴스 ID입니다.
   */
  async function removeModuleFromSandbox(
    groupId: string,
    instanceId: string,
  ): Promise<void> {
    const current = await readSandboxGroups();
    await writeSandboxGroups(
      current.map((group) =>
        group.id === groupId
          ? {
              ...group,
              members: group.members.filter(
                (member) => member.instanceId !== instanceId,
              ),
            }
          : group,
      ),
    );
  }

  /**
   * Sets the dependency-only flag for one sandbox module placement.
   * 샌드박스 모듈 배치 하나의 의존성 전용 플래그를 설정합니다.
   *
   * @param groupId - Target sandbox group ID. 대상 샌드박스 그룹 ID입니다.
   * @param instanceId - Placement instance ID to update. 갱신할 배치 인스턴스 ID입니다.
   * @param dependency - Whether the placement only provides lorebooks. 로어북만 제공하는지 여부입니다.
   */
  async function setSandboxMemberDependency(
    groupId: string,
    instanceId: string,
    dependency: boolean,
  ): Promise<void> {
    const current = await readSandboxGroups();
    await writeSandboxGroups(
      current.map((group) =>
        group.id === groupId
          ? {
              ...group,
              members: group.members.map((member) =>
                member.instanceId === instanceId
                  ? { ...member, dependency }
                  : member,
              ),
            }
          : group,
      ),
    );
  }

  let canvasWidth = $derived.by(() => {
    let width = 1200;
    groups.forEach((group, index) => {
      width = Math.max(width, groupPosition(group, index).x + 360);
    });
    return width;
  });

  let canvasHeight = $derived.by(() => {
    let height = 720;
    groups.forEach((group, index) => {
      height = Math.max(height, groupPosition(group, index).y + 520);
    });
    return height;
  });

  function defaultPosition(index: number): Position {
    return {
      x: 32 + (index % 3) * 340,
      y: 32 + Math.floor(index / 3) * 360,
    };
  }

  /**
   * Reads the stored canvas position of one sandbox group.
   * 샌드박스 그룹 하나의 저장된 캔버스 위치를 읽습니다.
   *
   * @param id - Sandbox group ID. 샌드박스 그룹 ID입니다.
   * @returns Stored position, if any. 저장된 위치(있는 경우).
   */
  function readStoredPosition(id: string): Position | undefined {
    return positions[id];
  }

  function groupPosition(group: ModuleSandboxGroup, index: number): Position {
    const saved = readStoredPosition(group.id);
    const candidate = saved ?? group.position;
    if (
      candidate &&
      Number.isFinite(candidate.x) &&
      Number.isFinite(candidate.y)
    ) {
      return candidate;
    }
    return defaultPosition(index);
  }

  async function createGroup(position = defaultPosition(groups.length)) {
    await addModuleSandboxGroup(
      `${m.moduleSandboxGroups_bundle()} ${groups.length + 1}`,
      position,
    );
  }

  async function createGroupAt(event: MouseEvent) {
    const canvas = event.currentTarget;
    if (!(canvas instanceof HTMLDivElement)) return;
    if (event.target !== canvas) return;
    const rect = canvas.getBoundingClientRect();
    await createGroup({
      x: Math.max(0, Math.round(event.clientX - rect.left - 150)),
      y: Math.max(0, Math.round(event.clientY - rect.top - 24)),
    });
  }

  async function removeGroup(id: string) {
    if (!(await alertConfirm(m.moduleSandboxGroups_removeGroupConfirm()))) {
      return;
    }
    await removeModuleSandboxGroup(id);
    delete positions[id];
    delete moduleChoice[id];
  }

  async function renameGroup(group: ModuleSandboxGroup) {
    const name = await alertInput(
      m.moduleSandboxGroups_title(),
      undefined,
      group.name,
    );
    if (!name.trim()) {
      return;
    }
    await updateModuleSandboxGroup(group.id, { name: name.trim() });
  }

  async function addModule(groupId: string) {
    const moduleId = moduleChoice[groupId];
    if (!moduleId) return;
    await addModuleToSandbox(groupId, moduleId);
    moduleChoice[groupId] = "";
  }

  function startDrag(
    event: PointerEvent,
    group: ModuleSandboxGroup,
    index: number,
  ) {
    if (event.button !== 0) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("button, input, select")) return;
    const origin = groupPosition(group, index);
    dragging = {
      groupId: group.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: { ...origin },
    };
    positions[group.id] = { ...origin };
    event.preventDefault();
  }

  function moveDrag(event: PointerEvent) {
    if (!dragging || event.pointerId !== dragging.pointerId) return;
    positions[dragging.groupId] = {
      x: Math.max(
        0,
        Math.round(dragging.origin.x + event.clientX - dragging.startX),
      ),
      y: Math.max(
        0,
        Math.round(dragging.origin.y + event.clientY - dragging.startY),
      ),
    };
  }

  async function endDrag(event: PointerEvent) {
    if (!dragging || event.pointerId !== dragging.pointerId) return;
    const completed = dragging;
    dragging = null;
    const position = positions[completed.groupId];
    await updateModuleSandboxGroup(completed.groupId, { position });
  }

  function moduleName(moduleId: string) {
    return (
      modules.find((module) => module.id === moduleId)?.name ??
      m.moduleSandboxGroups_missingModule()
    );
  }
</script>

<svelte:window
  onpointermove={moveDrag}
  onpointerup={endDrag}
  onpointercancel={endDrag}
/>

<div class="flex items-start justify-between gap-3 pb-3">
  <p class="text-sm text-textcolor2">{m.moduleSandboxGroups_usage()}</p>
  <button
    type="button"
    class="shrink-0 rounded-md border border-darkborderc bg-darkbutton px-3 py-2 text-sm hover:bg-selected cursor-pointer"
    onclick={() => createGroup()}
  >{m.moduleSandboxGroups_new()}</button>
</div>

<div class="h-[70vh] min-h-[32rem] overflow-auto rounded-lg border border-darkborderc bg-darkbg">
  <div
    class="relative text-textcolor/10"
    style={`width: ${canvasWidth}px; height: ${canvasHeight}px; background-image: radial-gradient(currentColor 1px, transparent 1px); background-size: 24px 24px;`}
    role="region"
    aria-label={m.moduleSandboxGroups_title()}
    ondblclick={createGroupAt}
  >
    {#each groups as group, index (group.id)}
      {@const position = groupPosition(group, index)}
      <section
        data-testid="module-sandbox-node"
        class="absolute w-[19rem] overflow-hidden rounded-lg border border-darkborderc bg-bgcolor text-textcolor shadow-lg {dragging?.groupId === group.id ? 'z-20 shadow-xl' : 'z-10'}"
        style={`left: ${position.x}px; top: ${position.y}px;`}
      >
        <div
          class="flex min-h-12 touch-none items-center gap-2 border-b border-darkborderc bg-darkbutton px-3 cursor-grab active:cursor-grabbing"
          role="toolbar"
          tabindex="0"
          aria-label={group.name}
          onpointerdown={(event) => startDrag(event, group, index)}
        >
          <span class="min-w-0 grow truncate font-semibold">{group.name}</span>
          <button
            type="button"
            class="shrink-0 rounded px-2 py-1 text-xs text-textcolor2 hover:bg-textcolor/10 hover:text-textcolor cursor-pointer"
            onclick={() => renameGroup(group)}
          >{m.edit()}</button>
          <button
            type="button"
            class="shrink-0 rounded px-2 py-1 text-xs text-textcolor2 hover:bg-textcolor/10 hover:text-draculared cursor-pointer"
            onclick={() => removeGroup(group.id)}
          >{m.moduleSandboxGroups_remove()}</button>
        </div>

        <div class="border-b border-darkborderc p-3">
          <div class="mb-1 text-xs text-textcolor2">
            {m.moduleSandboxGroups_modelShort()}
          </div>
          <ModelList
            value={group.subModel}
            onChange={(value: string) =>
              updateModuleSandboxGroup(group.id, { subModel: value })}
            blankable
            noneText={m.moduleSandboxGroups_defaultShort()}
            noMargin
          />
        </div>

        <div class="flex flex-col gap-2 p-3">
          {#each group.members as member (member.instanceId)}
            <div class="flex min-h-10 items-center gap-2 rounded-md border border-darkborderc bg-selected/30 px-3 py-2" class:opacity-60={member.dependency}>
              <span class="min-w-0 grow truncate text-sm font-medium">
                {moduleName(member.moduleId)}
              </span>
              <button
                type="button"
                aria-pressed={member.dependency === true}
                title={m.moduleSandboxGroups_dependencyHelp()}
                class="shrink-0 rounded px-2 py-1 text-xs hover:bg-textcolor/10 cursor-pointer {member.dependency ? 'bg-textcolor/10 text-textcolor' : 'text-textcolor2'}"
                onclick={() =>
                  setSandboxMemberDependency(
                    group.id,
                    member.instanceId,
                    !member.dependency,
                  )}
              >{m.moduleSandboxGroups_dependency()}</button>
              <button
                type="button"
                class="shrink-0 rounded px-2 py-1 text-xs text-textcolor2 hover:bg-textcolor/10 hover:text-draculared cursor-pointer"
                onclick={() =>
                  removeModuleFromSandbox(
                    group.id,
                    member.instanceId,
                  )}
              >{m.moduleSandboxGroups_remove()}</button>
            </div>
          {/each}
        </div>

        <div class="flex gap-2 border-t border-darkborderc p-3">
          <select
            aria-label={m.modules()}
            class="min-w-0 grow rounded-md border border-darkborderc bg-darkbutton px-2 py-2 text-sm"
            value={moduleChoice[group.id] ?? ""}
            onchange={(event) =>
              (moduleChoice[group.id] = event.currentTarget.value)}
          >
            <option value="">{m.modules()}</option>
            {#each modules.filter((module) => !group.members.some((member) => member.moduleId === module.id)) as module (module.id)}
              <option value={module.id}>{module.name}</option>
            {/each}
          </select>
          <button
            type="button"
            disabled={!moduleChoice[group.id]}
            class="rounded-md border border-darkborderc bg-darkbutton px-3 py-2 text-sm hover:bg-selected disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            onclick={() => addModule(group.id)}
          >{m.moduleSandboxGroups_add()}</button>
        </div>
      </section>
    {/each}
  </div>
</div>
