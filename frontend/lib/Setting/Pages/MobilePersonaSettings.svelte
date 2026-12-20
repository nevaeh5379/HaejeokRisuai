<script lang="ts">
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { alertConfirm, alertSelect } from "src/ts/gui/alert";
    import { getCharImage } from "src/ts/character/image";
    import { 
        changeUserPersona, 
        exportUserPersona, 
        importUserPersona, 
        selectUserImg 
    } from "src/ts/character/persona";
    import { getSqlStorage } from 'src/ts/storage/sql/sqlStorageFactory';
    import { storageVersion } from 'src/ts/storage/sql/storageEvents.svelte';
    import { createSqlQuery } from 'src/ts/storage/sql/sqlQuery.svelte';
    import type { PersonaFields, PersonaUpdate } from '@risuai/protocol/domain/persona.ts';
    import { onDestroy } from "svelte";
    import { 
        PlusIcon, 
        UserIcon, 
        CameraIcon, 
        CheckIcon, 
        SearchIcon, 
        XIcon, 
        PencilIcon, 
        ArrowLeft, 
        CopyIcon, 
        TrashIcon, 
        DownloadIcon, 
        UploadIcon,
        LayoutGridIcon,
        ListIcon
    } from "@lucide/svelte";

    // View state: 'list' for persona cards, 'edit' for active persona editor
    let viewMode = $state<'list' | 'edit'>('list');
    // Display layout: 'list' for vertical row list, 'grid' for image card grid
    let displayMode = $state<'list' | 'grid'>('list');
    let searchQuery = $state('');

    let personas = $state<PersonaFields[]>([]);
    let personasReady = $state(false);
    const activePersonaQuery = createSqlQuery({
        domains: ["persona"],
        query: async () => {
            const storage = await getSqlStorage();
            const active = await storage.persona.active.get();
            return active
                ? await active.get()
                : (await storage.persona.list(
                    { offset: 0, limit: 1 },
                    'name',
                    'icon',
                    'personaPrompt',
                    'note',
                    'largePortrait',
                ))[0] ?? null;
        },
    });
    let activeId = $derived(activePersonaQuery.data?.id ?? personas[0]?.id ?? '');
    let selectedPersona = $derived(
        personas.find((p) => p.id === activeId) ?? personas[0]
    );
    let selectedPersonaIcon = $derived(selectedPersona?.icon ?? '');

    async function loadPersonas() {
        const storage = await getSqlStorage();
        personas = (await storage.persona.list(
            { offset: 0, limit: 1000 },
            'name',
            'icon',
            'personaPrompt',
            'note',
            'largePortrait',
        )) as PersonaFields[];
        personasReady = true;
    }

    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    function persistSelectedPatch(patch: PersonaUpdate) {
        const id = selectedPersona?.id;
        if (!id) return;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            void getSqlStorage().then((storage) => storage.persona.update(id, patch));
        }, 150);
    }

    $effect(() => {
        void storageVersion.persona;
        void loadPersonas();
    });

    onDestroy(() => {
        if (saveTimer) clearTimeout(saveTimer);
    });

    let filteredPersonas = $derived.by(() => {
        const list = personas;
        const q = searchQuery.trim().toLowerCase();
        if (!q) {
            return list.map((p, idx) => ({ persona: p, originalIndex: idx }));
        }
        return list
            .map((p, idx) => ({ persona: p, originalIndex: idx }))
            .filter(({ persona }) => {
                const name = (persona.name || '').toLowerCase();
                const note = (persona.note || '').toLowerCase();
                const prompt = (persona.personaPrompt || '').toLowerCase();
                return name.includes(q) || note.includes(q) || prompt.includes(q);
            });
    });

    async function addNewPersona() {
        const sel = parseInt(await alertSelect([language.createfromScratch, language.importCharacter]));
        if (sel === 0) {
            const storage = await getSqlStorage();
            const created = await storage.persona.create('New Persona');
            await changeUserPersona(created.id);
            viewMode = 'edit';
        } else if (sel === 1) {
            await importUserPersona();
            viewMode = 'edit';
        }
    }

    async function duplicateCurrentPersona() {
        const current = selectedPersona;
        if (!current) return;
        const storage = await getSqlStorage();
        const created = await storage.persona.create(`${current.name || 'Persona'} (Copy)`);
        await created.update({
            icon: current.icon || '',
            personaPrompt: current.personaPrompt || '',
            note: current.note || '',
            largePortrait: current.largePortrait || false,
        });
        await changeUserPersona(created.id);
        viewMode = 'edit';
    }

    async function removeUserImg() {
        if (!selectedPersona) return;
        selectedPersona.icon = '';
        const storage = await getSqlStorage();
        await storage.persona.update(selectedPersona.id, { icon: '' });
    }

    async function deleteCurrentPersona() {
        if (personas.length <= 1 || !selectedPersona) return;
        const currentName = selectedPersona.name ?? '';
        const d = await alertConfirm(`${language.removeConfirm}${currentName}`);
        if (d) {
            const deletingId = selectedPersona.id;
            const next = personas.find((p) => p.id !== deletingId);
            const storage = await getSqlStorage();
            await storage.persona.delete(deletingId);
            if (next) await changeUserPersona(next.id);
            viewMode = 'list';
        }
    }

    function handleSelectPersona(id: string) {
        void changeUserPersona(id);
    }

    function handleEditPersona(id: string, e: MouseEvent) {
        e.stopPropagation();
        void changeUserPersona(id);
        viewMode = 'edit';
    }

    function goBackToList() {
        viewMode = 'list';
    }
</script>

{#if personasReady}
<div class="flex-1 flex flex-col min-h-0 w-full text-textcolor">
    {#if viewMode === 'list'}
        <!-- LIST VIEW -->
        <div class="flex flex-col gap-2.5 w-full flex-1 min-h-0">
            <!-- Search & Add & View Mode Toolbar -->
            <div class="flex items-center gap-1.5 shrink-0">
                <div class="relative flex-1">
                    <div class="absolute inset-y-0 left-2.5 flex items-center pointer-events-none text-textcolor2">
                        <SearchIcon size={15} />
                    </div>
                    <input 
                        type="text"
                        bind:value={searchQuery}
                        placeholder={`${language.persona} (${personas.length})...`}
                        class="w-full h-9 pl-8 pr-8 rounded-lg border border-darkborderc bg-darkbutton/70 text-textcolor placeholder-textcolor2/60 text-xs focus:outline-none focus:ring-1 focus:ring-selected/50 transition-all"
                    />
                    {#if searchQuery}
                        <button 
                            class="absolute inset-y-0 right-2 flex items-center text-textcolor2 hover:text-textcolor p-1"
                            onclick={() => { searchQuery = ''; }}
                            title="Clear"
                            aria-label="Clear search"
                        >
                            <XIcon size={14} />
                        </button>
                    {/if}
                </div>

                <!-- View Layout Toggle (List / Grid) -->
                <button
                    onclick={() => { displayMode = displayMode === 'list' ? 'grid' : 'list'; }}
                    class="h-9 w-9 rounded-lg bg-darkbutton/70 hover:bg-darkbutton text-textcolor2 hover:text-textcolor border border-darkborderc transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                    title={displayMode === 'list' ? "그리드 보기" : "목록 보기"}
                    aria-label="Toggle view mode"
                >
                    {#if displayMode === 'list'}
                        <LayoutGridIcon size={16} />
                    {:else}
                        <ListIcon size={16} />
                    {/if}
                </button>

                <!-- Add Persona Button (Clean '+' icon only) -->
                <button
                    onclick={addNewPersona}
                    class="h-9 w-9 rounded-lg bg-selected/20 hover:bg-selected/30 text-selected border border-selected/40 transition-colors cursor-pointer shrink-0 flex items-center justify-center font-medium shadow-xs"
                    title={language.createfromScratch || "Add Persona"}
                    aria-label={language.createfromScratch || "Add Persona"}
                >
                    <PlusIcon size={18} />
                </button>
            </div>

            <!-- Current Active Persona Mini Bar -->
            {#if selectedPersona}
                <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-selected/10 border border-selected/30 text-xs shrink-0">
                    <div class="flex items-center gap-1.5 min-w-0 flex-1">
                        <span class="text-selected font-semibold shrink-0">현재 활성:</span>
                        <span class="font-bold text-textcolor truncate">{selectedPersona.name || 'User'}</span>
                    </div>
                    <button
                        onclick={() => { viewMode = 'edit'; }}
                        class="text-selected hover:text-selected/80 font-medium px-1.5 py-0.5 rounded hover:bg-selected/10 transition-colors cursor-pointer shrink-0 flex items-center gap-1 text-[11px]"
                    >
                        <PencilIcon size={11} />
                        <span>{language.edit || '편집'}</span>
                    </button>
                </div>
            {/if}

            {#if displayMode === 'list'}
                <!-- Persona Cards List (List View) -->
                <div class="flex flex-col gap-1.5 flex-1 min-h-0 overflow-y-auto pr-0.5">
                    {#each filteredPersonas as { persona } (persona.id)}
                        {@const isSelected = persona.id === activeId}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <div
                            class="group relative flex items-center justify-between gap-2.5 p-2 rounded-lg border transition-all cursor-pointer active:scale-[0.99] {isSelected ? 'border-selected bg-selected/20 ring-1 ring-selected/70 shadow-xs' : 'border-darkborderc/70 bg-darkbg/40 hover:bg-darkbutton/50 hover:border-textcolor/30'}"
                            role="button"
                            tabindex="0"
                            onclick={() => handleSelectPersona(persona.id)}
                        >
                            <!-- Left Info: Avatar + Details -->
                            <div class="flex items-center gap-2.5 min-w-0 flex-1">
                                <!-- Avatar Thumbnail -->
                                <div class="relative w-9 rounded-md overflow-hidden bg-darkbg shrink-0 border border-darkborderc/50 flex items-center justify-center {persona.largePortrait ? 'h-13' : 'h-9'} shadow-xs">
                                    {#if persona.icon === ''}
                                        <UserIcon size={18} class="text-textcolor2/60" />
                                    {:else}
                                        {#await getCharImage(persona.icon, 'css', { thumbnail: true })}
                                            <div class="w-full h-full bg-darkbg animate-pulse"></div>
                                        {:then im}
                                            <div class="w-full h-full bg-cover bg-center" style={im}></div>
                                        {/await}
                                    {/if}
                                </div>

                                <!-- Name & Note Info -->
                                <div class="flex flex-col min-w-0 flex-1">
                                    <div class="flex items-center gap-1.5">
                                        <span class="font-bold text-xs sm:text-sm text-textcolor truncate leading-tight">
                                            {persona.name || 'New Persona'}
                                        </span>
                                        {#if isSelected}
                                            <span class="px-1.5 py-0.2 rounded-full text-[9px] bg-selected text-white font-medium shrink-0">
                                                선택됨
                                            </span>
                                        {/if}
                                    </div>
                                    {#if persona.note}
                                        <span class="text-[11px] text-textcolor2/80 truncate mt-0.5">
                                            {persona.note}
                                        </span>
                                    {/if}
                                </div>
                            </div>

                            <!-- Right Actions: Edit Button -->
                            <div class="flex items-center gap-1 shrink-0">
                                <button
                                    onclick={(e) => handleEditPersona(persona.id, e)}
                                    class="p-1.5 rounded-md text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors cursor-pointer flex items-center justify-center"
                                    title={language.edit || "Edit"}
                                    aria-label="Edit persona"
                                >
                                    <PencilIcon size={15} />
                                </button>
                            </div>
                        </div>
                    {/each}

                    {#if filteredPersonas.length === 0}
                        <div class="py-10 text-center text-xs text-textcolor2 flex flex-col items-center gap-2">
                            <SearchIcon size={20} class="opacity-40" />
                            <span>No personas match "{searchQuery}"</span>
                        </div>
                    {/if}
                </div>
            {:else}
                <!-- Persona Image Grid (Grid View: 2 cols in portrait, 3 cols in landscape) -->
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 flex-1 min-h-0 overflow-y-auto pr-0.5 content-start">
                    {#each filteredPersonas as { persona } (persona.id)}
                        {@const isSelected = persona.id === activeId}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <div
                            class="group relative flex flex-col rounded-lg border overflow-hidden transition-all cursor-pointer active:scale-[0.98] {isSelected ? 'border-selected ring-2 ring-selected/70 shadow-sm bg-selected/10' : 'border-darkborderc/70 bg-darkbg/40 hover:bg-darkbutton/50 hover:border-textcolor/30'}"
                            role="button"
                            tabindex="0"
                            onclick={() => handleSelectPersona(persona.id)}
                        >
                            <!-- Avatar Image (Aspect Square for clean card layout) -->
                            <div class="relative w-full aspect-square bg-darkbg overflow-hidden flex items-center justify-center border-b border-darkborderc/40">
                                {#if persona.icon === ''}
                                    <UserIcon size={32} class="text-textcolor2/40" />
                                {:else}
                                    {#await getCharImage(persona.icon, persona.largePortrait ? 'lgcss' : 'css', { thumbnail: true })}
                                        <div class="w-full h-full bg-darkbg animate-pulse"></div>
                                    {:then im}
                                        <div class="w-full h-full bg-cover bg-center" style={im}></div>
                                    {/await}
                                {/if}

                                <!-- Selected Badge (Top-left) -->
                                {#if isSelected}
                                    <div class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-selected text-white text-[9px] font-bold shadow-xs flex items-center gap-0.5">
                                        <CheckIcon size={10} />
                                        <span>선택됨</span>
                                    </div>
                                {/if}

                                <!-- Edit Button (Top-right) -->
                                <button
                                    onclick={(e) => handleEditPersona(persona.id, e)}
                                    class="absolute top-1 right-1 p-1 rounded bg-black/60 hover:bg-black/80 text-white/90 hover:text-white backdrop-blur-xs transition-colors cursor-pointer"
                                    title={language.edit || "Edit"}
                                    aria-label="Edit persona"
                                >
                                    <PencilIcon size={13} />
                                </button>
                            </div>

                            <!-- Name & Note Info -->
                            <div class="p-1.5 flex flex-col min-w-0 bg-darkbg/50">
                                <span class="font-bold text-xs text-textcolor truncate leading-tight">
                                    {persona.name || 'New Persona'}
                                </span>
                                {#if persona.note}
                                    <span class="text-[10px] text-textcolor2/80 truncate mt-0.5">
                                        {persona.note}
                                    </span>
                                {/if}
                            </div>
                        </div>
                    {/each}

                    {#if filteredPersonas.length === 0}
                        <div class="col-span-full py-10 text-center text-xs text-textcolor2 flex flex-col items-center gap-2">
                            <SearchIcon size={20} class="opacity-40" />
                            <span>No personas match "{searchQuery}"</span>
                        </div>
                    {/if}
                </div>
            {/if}
        </div>
    {:else}
        <!-- EDIT VIEW -->
        <div class="flex flex-col gap-3 w-full flex-1 min-h-0">
            <!-- Edit Header / Navigation Bar -->
            <div class="flex items-center justify-between pb-2 border-b border-darkborderc shrink-0">
                <button
                    onclick={goBackToList}
                    class="flex items-center gap-1 text-xs sm:text-sm font-medium text-textcolor hover:text-selected transition-colors cursor-pointer py-1 px-2 -ml-2 rounded-lg hover:bg-darkbutton"
                    aria-label="Back to persona list"
                >
                    <ArrowLeft size={16} />
                    <span>{language.goback || '목록'}</span>
                </button>

                <span class="font-bold text-xs sm:text-sm text-textcolor truncate max-w-[180px]">
                    {selectedPersona?.name || 'Persona'}
                </span>

                <button
                    onclick={goBackToList}
                    class="px-2.5 py-0.5 rounded-md bg-selected text-white text-xs font-semibold hover:bg-selected/90 transition-colors cursor-pointer shadow-xs"
                >
                    완료
                </button>
            </div>

            <!-- Edit Form Body (Scrollable) -->
            <div class="flex flex-col gap-3 flex-1 min-h-0 overflow-y-auto pr-0.5 pb-2">
                <!-- Top Card: Avatar + Name + Note -->
                <div class="p-3 rounded-xl border border-darkborderc bg-darkbg/35 flex flex-col sm:flex-row items-center sm:items-start gap-3">
                    <!-- Avatar Button -->
                    <div class="flex flex-col items-center gap-1.5 shrink-0">
                        <button
                            onclick={() => selectUserImg()}
                            class="group relative rounded-xl overflow-hidden border-2 border-darkborderc bg-darkbg hover:border-selected transition-all shadow-sm shrink-0 cursor-pointer {selectedPersona?.largePortrait ? 'w-20 h-28' : 'w-20 h-20'}"
                            title="Change Avatar"
                        >
                            {#if selectedPersonaIcon === ''}
                                <div class="w-full h-full flex items-center justify-center text-textcolor2/60 bg-darkbutton/50">
                                    <UserIcon size={32} />
                                </div>
                            {:else}
                                {#await getCharImage(selectedPersonaIcon, selectedPersona?.largePortrait ? 'lgcss' : 'css')}
                                    <div class="w-full h-full bg-darkbg animate-pulse"></div>
                                {:then im}
                                    <div class="w-full h-full" style={im}></div>
                                {/await}
                            {/if}

                            <!-- Hover/Active Overlay -->
                            <div class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-0.5 text-white text-[10px] font-medium">
                                <CameraIcon size={16} />
                                <span>Change</span>
                            </div>
                        </button>

                        <div class="flex items-center gap-1">
                            <button 
                                onclick={() => selectUserImg()}
                                class="px-2 py-0.5 rounded bg-darkbutton hover:bg-darkbutton/80 text-textcolor text-[11px] font-medium transition-colors cursor-pointer"
                            >
                                이미지 선택
                            </button>
                            {#if selectedPersonaIcon !== ''}
                                <button 
                                    onclick={removeUserImg}
                                    class="px-2 py-0.5 rounded hover:bg-draculared/20 text-textcolor2 hover:text-draculared text-[11px] font-medium transition-colors cursor-pointer"
                                >
                                    삭제
                                </button>
                            {/if}
                        </div>
                    </div>

                    <!-- Name & Note Inputs -->
                    <div class="flex flex-col gap-2 min-w-0 flex-1 w-full">
                        <div>
                            <span class="block text-[11px] font-semibold text-textcolor2 mb-0.5">{language.name}</span>
                            <TextInput 
                                marginBottom={false} 
                                size="sm" 
                                placeholder="User" 
                                bind:value={selectedPersona.name}
                                oninput={() => persistSelectedPatch({ name: selectedPersona.name })}
                                fullwidth
                            />
                        </div>


                            <div>
                                <span class="block text-[11px] font-semibold text-textcolor2 mb-0.5">{language.note}</span>
                                <TextInput 
                                marginBottom={false} 
                                size="sm" 
                                bind:value={() => selectedPersona.note ?? "", (value: string) => {
                                    selectedPersona.note = value;
                                }}
                                oninput={() => persistSelectedPatch({ note: selectedPersona.note })}
                                placeholder={language.personaNotePlaceholder}
                                fullwidth
                            />
                            </div>


                        <!-- Large Portrait Checkbox -->
                        {#if selectedPersona}
                            <div class="pt-0.5">
                                <Check bind:check={selectedPersona.largePortrait} onChange={(checked) => persistSelectedPatch({ largePortrait: checked })} name={language.largePortrait || "세로형 큰 이미지"} />
                            </div>
                        {/if}
                    </div>
                </div>

                <!-- Description / Prompt Card -->
                <div class="p-3 rounded-xl border border-darkborderc bg-darkbg/35 flex flex-col gap-1.5">
                    <span class="block text-[11px] font-semibold text-textcolor2 shrink-0">{language.description}</span>
                    <div class="w-full h-36">
                        <TextAreaInput 
                            autocomplete="off" 
                            height={"full"} 
                            bind:value={selectedPersona.personaPrompt}
                            onInput={() => persistSelectedPatch({ personaPrompt: selectedPersona.personaPrompt })}
                            placeholder={`페르소나에 대한 설명이나 프롬프트를 입력하세요.\n예: [{{user}}는 활발하고 정의감이 넘치는 모험가이다.]`} 
                            fullwidth
                        />
                    </div>
                </div>

                <!-- Action Buttons Card -->
                <div class="p-3 rounded-xl border border-darkborderc bg-darkbg/35 flex flex-col gap-2">
                    <span class="block text-[11px] font-semibold text-textcolor2 shrink-0">페르소나 관리</span>
                    <div class="grid grid-cols-2 gap-1.5">
                        <Button onclick={exportUserPersona} size="sm">
                            <span class="flex items-center justify-center gap-1.5 w-full text-xs">
                                <DownloadIcon size={13} />
                                <span>{language.export}</span>
                            </span>
                        </Button>
                        <Button onclick={importUserPersona} size="sm">
                            <span class="flex items-center justify-center gap-1.5 w-full text-xs">
                                <UploadIcon size={13} />
                                <span>{language.import}</span>
                            </span>
                        </Button>
                        <Button onclick={duplicateCurrentPersona} size="sm">
                            <span class="flex items-center justify-center gap-1.5 w-full text-xs">
                                <CopyIcon size={13} />
                                <span>복제</span>
                            </span>
                        </Button>
                        {#if personas.length > 1}
                            <Button styled="danger" size="sm" onclick={deleteCurrentPersona}>
                                <span class="flex items-center justify-center gap-1.5 w-full text-xs">
                                    <TrashIcon size={13} />
                                    <span>{language.remove}</span>
                                </span>
                            </Button>
                        {/if}
                    </div>
                </div>
            </div>
        </div>
    {/if}
</div>
{:else}
    <div class="flex-1 flex items-center justify-center text-textcolor2">Loading personas...</div>
{/if}
