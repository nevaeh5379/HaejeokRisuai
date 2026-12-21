<script module lang="ts">
    import type { TauriChatDragPayload } from 'src/ts/desktop/tauriChatWindows';

    /** Persisted state of an in-flight Tauri chat tab drag. 진행 중인 Tauri 채팅 탭 드래그의 상태입니다. */
    export interface TauriChatTabDragState {
        payload: TauriChatDragPayload;
        sourceGroupId: string;
        dropped: boolean;
        transferred: boolean;
    }

    let tauriChatTabDrag: TauriChatTabDragState | null = null;
    let lastWorkspaceSnapshotKey = '';
</script>

<script lang="ts">
    import { PlusIcon, XIcon } from '@lucide/svelte';
    import { onDestroy } from 'svelte';
    import { MobileGUI, sideBarClosing, sideBarStore, selectedCharID } from 'src/ts/core/stores.svelte';
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { activeGenerationChatIds } from 'src/ts/process/chat/runtimeState';
    import { isTauri, isTauriMacOS, isTauriWindows } from 'src/ts/core/platform';
    import { windowDragRegion } from 'src/ts/desktop/nativeWindowChrome';
    import { linuxCsdTabInsets } from 'src/ts/desktop/linuxWindowIntegration';
    import { alertError } from 'src/ts/gui/alert';
    import { RISU_CHAT_TAB_DRAG_TYPE } from 'src/ts/gui/dragTypes';
    import {
        clearActiveTauriChatDragPayload,
        clearTauriChatDockPreview,
        completeCurrentTauriTabTransfer,
        createTauriChatDragPayload,
        getActiveTauriChatDragPayload,
        getCurrentChatWorkspaceWindowId,
        findTauriWorkspaceWindowUnderCursor,
        isCurrentTauriCursorOutsideWindow,
        moveCurrentTauriWorkspaceWindowToCursor,
        moveTabToNewTauriWorkspaceWindow,
        openChatInNewTauriWindow,
        parseTauriChatDragPayload,
        publishActiveTauriChatDragPayload,
        publishCurrentTauriChatWorkspaceState,
        requestTauriChatTabTransferToWindow,
        resolveTauriOutsideTabDropAction,
        serializeTauriChatDragPayload,
        TAURI_CHAT_DRAG_MIME,
        updateTauriChatDockPreview,
    } from 'src/ts/desktop/tauriChatWindows';
    import {
        chatTabsStore,
        navigateToChatTab,
        type ChatTab,
    } from 'src/ts/chat/chatTabs.svelte';
    import { windowsChatPaneSurface } from './chatTabsPaneSurface';

    /**
     * Wraps the chat pane surface action so the layout key can act as a reactive trigger.
     * 레이아웃 키가 반응형 트리거로 동작하도록 채팅 팬 표면 액션을 감쌉니다.
     *
     * @param node - SVG surface element. SVG 표면 요소입니다.
     * @param layoutKey - Reactive layout key. 반응형 레이아웃 키입니다.
     * @returns Action lifecycle handlers. 액션 생명주기 핸들러입니다.
     */
    function chatPaneSurfaceAction(node: SVGSVGElement, layoutKey: string) {
        void layoutKey;
        const action = windowsChatPaneSurface(node);
        return {
            update(nextLayoutKey: string) {
                void nextLayoutKey;
                action?.update();
            },
            destroy() {
                action?.destroy();
            },
        };
    }

    interface Props {
        groupId: string;
        reserveSidebarSpace?: boolean;
        allowSplit?: boolean;
    }

    /** Mutable state of an in-flight pointer tab drag. 진행 중인 포인터 탭 드래그의 가변 상태입니다. */
    interface TabDragState {
        tabId: string;
        sourceGroupId: string;
        pointerId: number;
        pointerType: string;
        startX: number;
        startY: number;
        x: number;
        y: number;
        source: HTMLElement;
        active: boolean;
        targetGroupId?: string;
        targetIndex?: number;
        ghost?: HTMLElement;
        marker?: HTMLElement | null;
        holdTimer?: ReturnType<typeof setTimeout>;
        previousUserSelect?: string;
        detaching?: boolean;
    }

    let { groupId, reserveSidebarSpace = false, allowSplit = false }: Props = $props();
    const settingsKeys = ["showChatTabs"] as const;
    const settingsDefaults = { showChatTabs: true };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const appSettings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const activeNamesQuery = createSqlQuery({
        domains: ["character", "chat"],
        query: async () => {
            const chaId = activeSelection.chaId;
            const chatId = activeSelection.chatId;
            if (!chaId && !chatId) return { characterName: "", chatName: "" };
            const sql = await getSqlStorage();
            const [character, chat] = await Promise.all([
                chaId ? sql.character.read(chaId, "name") : Promise.resolve(null),
                chatId ? sql.chat.read(chatId, "name") : Promise.resolve(null),
            ]);
            return {
                characterName: character?.name ?? "",
                chatName: chat?.name ?? "",
            };
        },
    });
    let activeCharacterName = $derived(activeNamesQuery.data?.characterName ?? "");
    let activeChatName = $derived(activeNamesQuery.data?.chatName ?? "");
    let showTabs = $derived(appSettings.showChatTabs);
    let groupTabs = $derived(chatTabsStore.tabsForGroup(groupId));
    let windowsPaneSurfaceLayoutKey = $derived(
        `${chatTabsStore.getGroup(groupId)?.activeTabId ?? ''}:${groupTabs.map((tab) => tab.id).join(',')}:${reserveSidebarSpace}:${$MobileGUI}`,
    );
    let currentWorkspaceWindowId = $derived(getCurrentChatWorkspaceWindowId());
    let isFirstWorkspaceGroup = $derived(chatTabsStore.groups[0]?.id === groupId);
    let reserveMainMacOSTrafficLights = $derived(
        currentWorkspaceWindowId === 'main' &&
        isFirstWorkspaceGroup &&
        ($MobileGUI || $sideBarClosing || !$sideBarStore),
    );
    let reserveMacOSTrafficLights = $derived(
        currentWorkspaceWindowId !== 'main' && isFirstWorkspaceGroup,
    );
    let contextMenu = $state<{ tabId: string; x: number; y: number } | null>(null);
    let drag: TabDragState | null = null;
    let suppressClickTabId: string | null = null;
    let detachedDropActive = $state(false);
    let nativeDragMarker: HTMLElement | undefined;
    let dockPreviewTimer: ReturnType<typeof setInterval> | null = null;
    let dockPreviewUpdatePromise: Promise<void> | null = null;

    onDestroy(() => {
        clearTabDrag();
        stopTauriDockPreview();
    });

    $effect(() => {
        if (chatTabsStore.focusedGroupId !== groupId) return;
        const characterId = activeSelection.chaId;
        const chatId = activeSelection.chatId;
        if (characterId && chatId) {
            chatTabsStore.syncActiveTarget(characterId, chatId, groupId);
        }
    });

    $effect(() => {
        if (!isTauri) return;
        const snapshotKey = JSON.stringify(chatTabsStore.snapshot());
        if (snapshotKey === lastWorkspaceSnapshotKey) return;
        lastWorkspaceSnapshotKey = snapshotKey;
        void publishCurrentTauriChatWorkspaceState();
    });

    function getTabLabel(tab: ChatTab) {
        if (
            tab.characterId === activeSelection.chaId &&
            tab.chatId === activeSelection.chatId
        ) {
            return {
                characterName: activeCharacterName || tab.characterName || 'RisuAI',
                chatName: activeChatName || tab.chatName || 'Chat',
            };
        }
        return {
            characterName: tab.characterName || 'RisuAI',
            chatName: tab.chatName || 'Chat',
        };
    }

    function addTab() {
        chatTabsStore.focusGroup(groupId);
        chatTabsStore.addFromCurrent(groupId);
    }

    async function closeTab(event: Event, tab: ChatTab) {
        event.stopPropagation();
        const result = chatTabsStore.close(tab.id);
        if (result.activeChanged && result.activeTab) {
            await navigateToChatTab(result.activeTab.id);
        }
    }

    function openContextMenu(event: MouseEvent, tab: ChatTab) {
        event.preventDefault();
        if ($MobileGUI) return;
        event.stopPropagation();
        contextMenu = {
            tabId: tab.id,
            x: Math.max(8, Math.min(event.clientX, window.innerWidth - 220)),
            y: Math.max(8, Math.min(event.clientY, window.innerHeight - 320)),
        };
        void navigateToChatTab(tab.id);
    }

    async function openInNewWindow(tab: ChatTab) {
        contextMenu = null;
        const label = getTabLabel(tab);
        try {
            await openChatInNewTauriWindow(
                tab,
                `${label.characterName} · ${label.chatName}`,
                label,
            );
        } catch (error) {
            console.error("[ChatTabs] Failed to open Tauri chat window", error);
            void alertError(error);
        }
    }

    async function splitRight(tabId: string) {
        const tab = chatTabsStore.splitRight(tabId);
        contextMenu = null;
        if (tab) await navigateToChatTab(tab.id);
    }

    async function moveTab(tabId: string, direction: -1 | 1) {
        const tab = chatTabsStore.moveToAdjacentGroup(tabId, direction);
        contextMenu = null;
        if (tab) await navigateToChatTab(tab.id);
    }

    function selectTab(event: MouseEvent, tabId: string) {
        if (suppressClickTabId === tabId) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        void navigateToChatTab(tabId);
    }

    function startTabDrag(event: PointerEvent, tab: ChatTab) {
        if (isTauri && event.pointerType === 'mouse') return;
        if (event.button !== 0) return;
        const target = event.target;
        if (target instanceof Element && target.closest('[data-tab-close]')) return;
        if (!(event.currentTarget instanceof HTMLElement)) return;
        const source = event.currentTarget;
        clearTabDrag();
        drag = {
            tabId: tab.id,
            sourceGroupId: tab.groupId,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            startX: event.clientX,
            startY: event.clientY,
            x: event.clientX,
            y: event.clientY,
            source,
            active: false,
        };
        if (event.pointerType !== 'mouse') {
            drag.holdTimer = setTimeout(() => activateTabDrag(), 180);
        }
    }

    function activateTabDrag() {
        if (!drag || drag.active) return;
        drag.active = true;
        contextMenu = null;
        drag.source.classList.add('chat-tab-chosen');
        try {
            drag.source.setPointerCapture(drag.pointerId);
        } catch {
            // The pointer may have been cancelled between the hold timer and activation.
        }
        const rect = drag.source.getBoundingClientRect();
        const cloned = drag.source.cloneNode(true);
        if (!(cloned instanceof HTMLElement)) return;
        const ghost = cloned;
        ghost.removeAttribute('id');
        ghost.classList.add('chat-tab-dragging');
        ghost.style.position = 'fixed';
        ghost.style.left = '0';
        ghost.style.top = '0';
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        ghost.style.pointerEvents = 'none';
        ghost.style.zIndex = '200';
        ghost.style.opacity = '0.9';
        document.body.appendChild(ghost);
        drag.previousUserSelect = document.body.style.userSelect;
        document.body.style.userSelect = 'none';
        drag.ghost = ghost;
        updateTabDropTarget();
    }

    function moveTabDrag(event: PointerEvent) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        const distance = Math.hypot(drag.x - drag.startX, drag.y - drag.startY);
        if (!drag.active) {
            if (drag.pointerType !== 'mouse') {
                if (distance > 8) clearTabDrag();
                return;
            }
            if (distance < 5) return;
            activateTabDrag();
        }
        event.preventDefault();
        updateTabDropTarget();
    }

    /**
     * Moves the drag ghost to the cursor and clears the previous drop marker
     * and target from the drag state.
     *
     * 드래그 고스트를 커서로 옮기고 이전 드롭 마커와 대상 상태를 정리합니다.
     *
     * @param activeDrag - Current drag state. 현재 드래그 상태입니다.
     */
    function moveGhostAndClearDropTarget(activeDrag: TabDragState) {
        activeDrag.ghost?.style.setProperty('transform', `translate(${activeDrag.x + 12}px, ${activeDrag.y + 12}px)`);
        activeDrag.marker?.classList.remove('chat-tab-drop-before');
        activeDrag.marker = undefined;
        activeDrag.targetGroupId = undefined;
        activeDrag.targetIndex = undefined;
    }

    function updateTabDropTarget() {
        if (!drag?.active) return;
        const activeDrag = drag;
        moveGhostAndClearDropTarget(activeDrag);

        const pointed = document.elementFromPoint(activeDrag.x, activeDrag.y);
        const list = pointed instanceof Element ? pointed.closest<HTMLElement>('[data-chat-tab-list]') : null;
        const targetGroupId = list?.dataset.groupId;
        if (!list || !targetGroupId) return;
        const tabs = Array.from(list.querySelectorAll<HTMLElement>('[data-chat-tab-id]'))
            .filter((item) => item.dataset.chatTabId !== activeDrag.tabId);
        let targetIndex = tabs.findIndex((item) => activeDrag.x < item.getBoundingClientRect().left + item.offsetWidth / 2);
        if (targetIndex < 0) targetIndex = tabs.length;
        const marker = targetIndex < tabs.length ? tabs[targetIndex] : list.querySelector<HTMLElement>('[data-tab-add]');
        marker?.classList.add('chat-tab-drop-before');
        activeDrag.marker = marker;
        activeDrag.targetGroupId = targetGroupId;
        activeDrag.targetIndex = targetIndex;
    }

    /**
     * Opens the dragged tab in a new Tauri window, detaches it from the
     * current store and navigates when the active tab changed.
     *
     * 드래그된 탭을 새 Tauri 창에서 열고 현재 저장소에서 분리하며, 활성 탭이
     * 바뀌면 이동합니다.
     *
     * @param tab - Tab being detached. 분리할 탭입니다.
     */
    async function detachTabToNewWindow(tab: ChatTab) {
        const label = getTabLabel(tab);
        await openChatInNewTauriWindow(
            tab,
            `${label.characterName} · ${label.chatName}`,
            label,
        );
        const result = chatTabsStore.detach(tab.id);
        clearTabDrag();
        if (result.becameEmpty) {
            selectedCharID.set(-1);
        } else if (result.activeChanged && result.activeTab) {
            await navigateToChatTab(result.activeTab.id);
        }
    }

    async function detachDraggedTab() {
        if (!isTauri || !drag?.active || drag.targetGroupId || drag.detaching) return;
        const activeDrag = drag;
        const tab = chatTabsStore.tabs.find((item) => item.id === activeDrag.tabId);
        if (!tab) return;

        activeDrag.detaching = true;
        const sourceWindowId = getCurrentChatWorkspaceWindowId();
        const action = resolveTauriOutsideTabDropAction(
            sourceWindowId,
            chatTabsStore.tabs.length,
            null,
        );
        if (action === 'move-current-window') {
            await moveCurrentTauriWorkspaceWindowToCursor();
            clearTabDrag();
            return;
        }
        try {
            await detachTabToNewWindow(tab);
        } catch (error) {
            activeDrag.detaching = false;
            console.error('[ChatTabs] Failed to detach Tauri chat tab', error);
            clearTabDrag();
            void alertError(error);
        }
    }

    /**
     * Reports whether a completed Tauri drag lacks an in-group drop target
     * and may detach into another window.
     *
     * 완료된 Tauri 드래그에 그룹 내 드롭 대상이 없고 다른 창으로 분리할 수
     * 있는지 보고합니다.
     *
     * @param activeDrag - Current drag state. 현재 드래그 상태입니다.
     * @param completed - Whether the drag became active. 드래그가 활성되었는지 여부입니다.
     * @returns Whether an outside-window detach may run. 창 밖 분리가 진행될 수 있으면 true입니다.
     */
    function canDetachTauriTab(activeDrag: TabDragState, completed: boolean): boolean {
        return completed && isTauri && !activeDrag.detaching && (!activeDrag.targetGroupId || activeDrag.targetIndex === undefined);
    }

    /**
     * Checks whether the Tauri cursor left the window after a targetless
     * drag and detaches the tab in that case. Returns true when the drag was
     * handled and the caller should stop.
     *
     * 대상 없는 드래그 후 Tauri 커서가 창 밖으로 나갔는지 확인하고, 그 경우
     * 탭을 분리합니다. 드래그가 처리되어 호출 측이 멈춰야 하면 true를 반환합니다.
     *
     * @returns Whether the drag was handled. 드래그가 처리되었는지 여부입니다.
     */
    async function tryDetachTauriTabOutsideWindow(): Promise<boolean> {
        try {
            if (await isCurrentTauriCursorOutsideWindow()) {
                await detachDraggedTab();
                setTimeout(() => { suppressClickTabId = null; }, 0);
                return true;
            }
        } catch (error) {
            console.error('[ChatTabs] Failed to inspect Tauri tab drop position', error);
        }
        return false;
    }

    /**
     * Moves the dropped tab into its target group and navigates when the
     * group changed.
     *
     * 드롭된 탭을 대상 그룹으로 이동하고 그룹이 바뀌면 이동합니다.
     *
     * @param tabId - Dropped tab id. 드롭된 탭 id입니다.
     * @param sourceGroupId - Group the drag started from. 드래그 시작 그룹입니다.
     * @param targetGroupId - Group under the cursor. 커서 아래의 그룹입니다.
     * @param targetIndex - Insertion index. 삽입 인덱스입니다.
     */
    async function moveDroppedTab(tabId: string, sourceGroupId: string, targetGroupId: string, targetIndex: number) {
        const moved = chatTabsStore.moveTab(tabId, targetGroupId, targetIndex);
        if (moved && sourceGroupId !== targetGroupId) await navigateToChatTab(moved.id);
    }

    async function stopTabDrag(event: PointerEvent) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        const completed = drag.active;
        const activeDrag = drag;
        const { tabId, sourceGroupId, targetGroupId, targetIndex } = activeDrag;
        if (completed) suppressClickTabId = tabId;

        if (canDetachTauriTab(activeDrag, completed)) {
            if (await tryDetachTauriTabOutsideWindow()) return;
        }

        clearTabDrag();
        if (completed) setTimeout(() => { suppressClickTabId = null; }, 0);
        if (!completed || !targetGroupId || targetIndex === undefined) return;
        await moveDroppedTab(tabId, sourceGroupId, targetGroupId, targetIndex);
    }

    function clearTabDrag() {
        if (!drag) return;
        if (drag.holdTimer) clearTimeout(drag.holdTimer);
        drag.marker?.classList.remove('chat-tab-drop-before');
        drag.source.classList.remove('chat-tab-chosen');
        drag.ghost?.remove();
        document.body.style.userSelect = drag.previousUserSelect ?? '';
        drag = null;
    }

    function closeOthers(tabId: string) {
        chatTabsStore.closeOthers(tabId);
        contextMenu = null;
    }

    function readWorkspaceDragPayload(dataTransfer: DataTransfer | null) {
        if (!dataTransfer) return null;
        const custom = dataTransfer.getData(TAURI_CHAT_DRAG_MIME);
        if (custom) return parseTauriChatDragPayload(custom);
        const active = getActiveTauriChatDragPayload();
        return active?.sourceWindowId === getCurrentChatWorkspaceWindowId() ? null : active;
    }

    function canAcceptWorkspaceDrag(dataTransfer: DataTransfer | null) {
        if (!isTauri || !dataTransfer) return false;
        if (Array.from(dataTransfer.types).some(
            (type) => type === TAURI_CHAT_DRAG_MIME || type === RISU_CHAT_TAB_DRAG_TYPE,
        )) return true;
        const active = getActiveTauriChatDragPayload();
        return Boolean(active && active.sourceWindowId !== getCurrentChatWorkspaceWindowId());
    }

    function stopTauriDockPreview() {
        if (dockPreviewTimer) clearInterval(dockPreviewTimer);
        dockPreviewTimer = null;
        const payload = tauriChatTabDrag?.payload;
        if (payload) void clearTauriChatDockPreview(payload);
    }

    function startTauriDockPreview(payload: TauriChatDragPayload) {
        stopTauriDockPreview();
        const update = async () => {
            if (dockPreviewUpdatePromise || tauriChatTabDrag?.payload.transferId !== payload.transferId) return;
            dockPreviewUpdatePromise = (async () => {
                try {
                    await updateTauriChatDockPreview(payload);
                } catch (error) {
                    console.debug('[ChatTabs] Failed to update Tauri dock preview', error);
                }
            })();
            try {
                await dockPreviewUpdatePromise;
            } finally {
                dockPreviewUpdatePromise = null;
            }
        };
        void update();
        dockPreviewTimer = setInterval(() => void update(), 100);
    }

    function startTauriMainTabDrag(event: DragEvent, tab: ChatTab) {
        if (!isTauri || !event.dataTransfer) {
            event.preventDefault();
            return;
        }
        clearTabDrag();
        contextMenu = null;
        const payload = createTauriChatDragPayload(tab);
        const state = {
            payload,
            sourceGroupId: tab.groupId,
            dropped: false,
            transferred: false,
        };
        tauriChatTabDrag = state;
        suppressClickTabId = tab.id;
        const serialized = serializeTauriChatDragPayload(payload);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(RISU_CHAT_TAB_DRAG_TYPE, serialized);
        event.dataTransfer.setData(TAURI_CHAT_DRAG_MIME, serialized);
        publishActiveTauriChatDragPayload(payload);
        startTauriDockPreview(payload);
        if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.classList.add('chat-tab-chosen');
        }

    }

    function clearNativeTabDropMarker() {
        nativeDragMarker?.classList.remove('chat-tab-drop-before');
        nativeDragMarker = undefined;
    }

    function updateNativeTabDropTarget(
        list: HTMLElement,
        clientX: number,
        sourceTabId?: string,
    ) {
        clearNativeTabDropMarker();
        const tabs = Array.from(list.querySelectorAll<HTMLElement>('[data-chat-tab-id]'))
            .filter((item) => item.dataset.chatTabId !== sourceTabId);
        let targetIndex = tabs.findIndex(
            (item) => clientX < item.getBoundingClientRect().left + item.offsetWidth / 2,
        );
        if (targetIndex < 0) targetIndex = tabs.length;
        const marker = targetIndex < tabs.length ? tabs[targetIndex] : list.querySelector<HTMLElement>('[data-tab-add]');
        marker?.classList.add('chat-tab-drop-before');
        nativeDragMarker = marker ?? undefined;
        return targetIndex;
    }

    /**
     * Resolves where a released Tauri drag ends — transfer to the window
     * under the cursor, move the current window, or open a new workspace
     * window with the tab — and runs the matching operation.
     *
     * 놓여진 Tauri 드래그의 끝(커서 아래 창으로 이관, 현재 창 이동, 새 작업
     * 창에서 탭 열기)을 판단하고 해당 작업을 실행합니다.
     *
     * @param state - Drag state being resolved. 판단 중인 드래그 상태입니다.
     * @param tab - Tab being dragged. 드래그 중인 탭입니다.
     */
    async function resolveTauriMainTabDrop(state: TauriChatTabDragState, tab: ChatTab) {
        if (state.dropped || state.transferred) return;
        if (!(await isCurrentTauriCursorOutsideWindow())) return;

        const targetWindowId = await findTauriWorkspaceWindowUnderCursor(
            state.payload.sourceWindowId,
        );
        const action = resolveTauriOutsideTabDropAction(
            state.payload.sourceWindowId,
            chatTabsStore.tabs.length,
            targetWindowId,
        );
        if (action === 'transfer' && targetWindowId) {
            const accepted = await requestTauriChatTabTransferToWindow(
                state.payload,
                targetWindowId,
            );
            if (accepted) {
                state.transferred = true;
                await completeCurrentTauriTabTransfer(state.payload);
            }
            return;
        }
        if (action === 'move-current-window') {
            await moveCurrentTauriWorkspaceWindowToCursor();
            return;
        }

        const label = getTabLabel(tab);
        const created = await moveTabToNewTauriWorkspaceWindow(
            tab,
            `${label.characterName} · ${label.chatName}`,
            label,
        );
        if (created) {
            state.transferred = true;
            await completeCurrentTauriTabTransfer(state.payload);
        }
    }

    async function endTauriMainTabDrag(event: DragEvent, tab: ChatTab) {
        const state = tauriChatTabDrag;
        if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.classList.remove('chat-tab-chosen');
        }
        clearNativeTabDropMarker();
        if (!state || state.payload.tab.id !== tab.id) return;
        tauriChatTabDrag = null;
        if (dockPreviewTimer) clearInterval(dockPreviewTimer);
        dockPreviewTimer = null;

        try {
            await resolveTauriMainTabDrop(state, tab);
        } catch (error) {
            console.error('[ChatTabs] Failed to detach Tauri workspace tab', error);
            void alertError(error);
        } finally {
            if (dockPreviewUpdatePromise) await dockPreviewUpdatePromise;
            await clearTauriChatDockPreview(state.payload);
            clearActiveTauriChatDragPayload(state.payload.transferId);
            setTimeout(() => { suppressClickTabId = null; }, 0);
        }
    }

    function dragTabListOver(event: DragEvent) {
        if (!canAcceptWorkspaceDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        if (!(event.currentTarget instanceof HTMLElement)) return;
        const sourceTabId = tauriChatTabDrag?.payload.tab.id;
        updateNativeTabDropTarget(event.currentTarget, event.clientX, sourceTabId);
        detachedDropActive = !tauriChatTabDrag;
    }

    function leaveTabListDrag(event: DragEvent) {
        const list = event.currentTarget;
        const next = event.relatedTarget;
        if (next instanceof Node && list instanceof HTMLElement && list.contains(next)) return;
        clearNativeTabDropMarker();
        detachedDropActive = false;
    }

    /**
     * Moves a locally dragged tab into this group and navigates when the
     * source group differs.
     *
     * 로컬에서 드래그된 탭을 이 그룹으로 이동하고 시작 그룹이 다르면 이동합니다.
     *
     * @param localState - Local drag state. 로컬 드래그 상태입니다.
     * @param targetIndex - Insertion index. 삽입 인덱스입니다.
     */
    async function moveLocalDropTab(localState: TauriChatTabDragState, targetIndex: number) {
        const moved = chatTabsStore.moveTab(
            localState.payload.tab.id,
            groupId,
            targetIndex,
        );
        localState.dropped = Boolean(moved);
        if (moved && localState.sourceGroupId !== groupId) {
            await navigateToChatTab(moved.id);
        }
    }

    async function dropTabList(event: DragEvent) {
        if (!isTauri || !canAcceptWorkspaceDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        detachedDropActive = false;
        const localState = tauriChatTabDrag;
        const payload = readWorkspaceDragPayload(event.dataTransfer);
        const sourceTabId = localState?.payload.tab.id ?? payload?.tab.id;
        if (!(event.currentTarget instanceof HTMLElement)) return;
        const targetIndex = updateNativeTabDropTarget(
            event.currentTarget,
            event.clientX,
            sourceTabId,
        );
        clearNativeTabDropMarker();

        if (localState) {
            await moveLocalDropTab(localState, targetIndex);
            return;
        }

        // Cross-window ownership transfer is resolved by the source window on
        // dragend using native window hit-testing. WKWebView does not reliably
        // preserve custom MIME/drop callbacks across macOS windows.
        if (!payload) return;
    }

    function closeToRight(tabId: string) {
        chatTabsStore.closeToRight(tabId);
        contextMenu = null;
    }
</script>

<svelte:window
    onclick={() => { contextMenu = null }}
    onpointermove={moveTabDrag}
    onpointerup={stopTabDrag}
    onpointercancel={clearTabDrag}
/>

{#if showTabs}
    <div
        class="rs-chat-tab-strip-shell shrink-0 w-full"
        use:linuxCsdTabInsets
        class:macos-traffic-light-clearance={reserveMainMacOSTrafficLights || reserveMacOSTrafficLights}
    >
        <div
            class="rs-chat-tab-traffic-light-spacer"
            use:windowDragRegion
            aria-hidden="true"
        ></div>
        <div
        data-chat-tab-list
        data-group-id={groupId}
        role="tablist"
        tabindex="-1"
        ondragover={dragTabListOver}
        ondragleave={leaveTabListDrag}
        ondrop={(event) => void dropTabList(event)}
        use:windowDragRegion={{ windowsOnly: true, selfOnly: true }}
        class="rs-chat-tab-list shrink-0 h-10 flex items-end gap-1 pr-2 pt-1 overflow-x-auto bg-darkbg/70 border-b border-darkborderc backdrop-blur-sm"
        class:ring-2={detachedDropActive}
        class:ring-blue-500={detachedDropActive}
        class:pl-14={!$MobileGUI && reserveSidebarSpace && !isTauriMacOS}
        class:pl-8={!$MobileGUI && !reserveSidebarSpace && isTauriWindows}
        class:pl-2={$MobileGUI || (!reserveSidebarSpace && !isTauriWindows) || isTauriMacOS}
        class:ring-1={!$MobileGUI && chatTabsStore.focusedGroupId === groupId && chatTabsStore.groups.length > 1}
        class:ring-textcolor2={!$MobileGUI && chatTabsStore.focusedGroupId === groupId && chatTabsStore.groups.length > 1}
        style:padding-right={isTauriWindows ? "140px" : undefined}
        class:macos-aux-titlebar-tabs={reserveMacOSTrafficLights}
        class:macos-main-titlebar-tabs-closed={reserveMainMacOSTrafficLights}
    >
        {#each groupTabs as tab (tab.id)}
            {@const label = getTabLabel(tab)}
            {@const active = chatTabsStore.getGroup(groupId)?.activeTabId === tab.id}
            {@const generating = $activeGenerationChatIds.has(tab.chatId)}
            <button
                data-chat-tab-id={tab.id}
                data-active={active}
                class="rs-chat-tab group h-9 min-w-32 max-w-56 px-2 rounded-t-md flex items-center gap-2 border border-b-0 border-darkborderc transition-colors cursor-grab active:cursor-grabbing select-none"
                class:bg-selected={active}
                class:bg-bgcolor={!active}
                class:text-textcolor={active}
                class:text-textcolor2={!active}
                title={`${label.characterName} · ${label.chatName}`}
                draggable={isTauri}
                onclick={(event) => selectTab(event, tab.id)}
                ondragstart={(event) => startTauriMainTabDrag(event, tab)}
                ondragend={(event) => void endTauriMainTabDrag(event, tab)}
                onpointerdown={(event) => startTabDrag(event, tab)}
                oncontextmenu={(event) => openContextMenu(event, tab)}
            >
                {#if generating}
                    <span class="w-3 h-3 shrink-0 rounded-full border-2 border-current border-r-transparent animate-spin"></span>
                {:else if tab.unread}
                    <span class="w-2 h-2 shrink-0 rounded-full bg-green-500"></span>
                {/if}
                <span class="min-w-0 flex-1 text-left leading-tight">
                    <span class="block truncate text-xs font-medium">{label.characterName}</span>
                    <span class="block truncate text-[10px] opacity-70">{label.chatName}</span>
                </span>
                {#if chatTabsStore.tabs.length > 1}
                    <span
                        data-tab-close
                        role="button"
                        tabindex="0"
                        class="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100 hover:bg-black/20"
                        onclick={(event) => void closeTab(event, tab)}
                        onkeydown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                void closeTab(event, tab);
                            }
                        }}
                        aria-label="Close chat tab"
                    >
                        <XIcon size={14} />
                    </span>
                {/if}
            </button>
        {/each}
        <div
            class="rs-chat-tab-window-drag-surface min-w-8 flex-1 self-stretch"
            use:windowDragRegion
            aria-hidden="true"
        ></div>
        <button
            data-tab-add
            class="h-8 w-8 mb-0.5 shrink-0 flex items-center justify-center rounded-md text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors"
            title="New chat tab"
            aria-label="New chat tab"
            onclick={addTab}
        >
            <PlusIcon size={17} />
        </button>
        </div>
    </div>
    {#if isTauriWindows}
        <svg
            class="rs-chat-pane-surface"
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            aria-hidden="true"
            use:chatPaneSurfaceAction={windowsPaneSurfaceLayoutKey}
        >
            <path data-chat-pane-shape class="rs-chat-pane-surface-shape" />
        </svg>
    {/if}
{:else if isTauriWindows}
    <div
        class="absolute inset-x-0 top-0 z-10 h-10 bg-transparent"
        use:windowDragRegion
        aria-hidden="true"
    ></div>
{/if}

{#if contextMenu && showTabs}
    {@const menuTab = chatTabsStore.tabs.find((tab) => tab.id === contextMenu?.tabId)}
    {#if menuTab}
        <div
            role="menu"
            tabindex="-1"
            class="fixed z-[100] w-52 rounded-md border border-darkborderc bg-darkbg py-1 text-sm text-textcolor shadow-2xl"
            style:left={`${contextMenu.x}px`}
            style:top={`${contextMenu.y}px`}
            onclick={(event) => event.stopPropagation()}
            onkeydown={(event) => event.stopPropagation()}
            oncontextmenu={(event) => event.preventDefault()}
        >
            {#if isTauri}
                <button class="w-full px-3 py-2 text-left hover:bg-selected" onclick={() => void openInNewWindow(menuTab)}>새 창에서 열기</button>
                <div class="my-1 border-t border-darkborderc"></div>
            {/if}
            {#if allowSplit && chatTabsStore.canSplit()}
                <button class="w-full px-3 py-2 text-left hover:bg-selected" onclick={() => void splitRight(menuTab.id)}>오른쪽으로 분할</button>
                <div class="my-1 border-t border-darkborderc"></div>
            {/if}
            {#if chatTabsStore.hasAdjacentGroup(menuTab.groupId, -1)}
                <button class="w-full px-3 py-2 text-left hover:bg-selected" onclick={() => void moveTab(menuTab.id, -1)}>왼쪽 그룹으로 이동</button>
            {/if}
            {#if chatTabsStore.hasAdjacentGroup(menuTab.groupId, 1)}
                <button class="w-full px-3 py-2 text-left hover:bg-selected" onclick={() => void moveTab(menuTab.id, 1)}>오른쪽 그룹으로 이동</button>
            {/if}
            {#if chatTabsStore.groups.length > 1}
                <div class="my-1 border-t border-darkborderc"></div>
            {/if}
            <button class="w-full px-3 py-2 text-left hover:bg-selected" onclick={() => closeOthers(menuTab.id)}>다른 탭 닫기</button>
            <button class="w-full px-3 py-2 text-left hover:bg-selected" onclick={() => closeToRight(menuTab.id)}>오른쪽 탭 닫기</button>
            <button class="w-full px-3 py-2 text-left hover:bg-selected" onclick={(event) => void closeTab(event, menuTab)}>닫기</button>
        </div>
    {/if}
{/if}

<style>
    :global(.chat-tab-chosen) {
        opacity: 0.45;
    }

    :global(.chat-tab-dragging) {
        cursor: grabbing;
        box-shadow: 0 8px 24px rgb(0 0 0 / 0.35);
    }

    :global(.chat-tab-drop-before) {
        box-shadow: -3px 0 0 var(--risu-theme-textcolor2);
    }

    :global(html[data-risu-chat-dock-preview='true'] [data-chat-tab-list]) {
        outline: 2px solid rgb(59 130 246);
        outline-offset: -2px;
        box-shadow: inset 0 -2px 0 rgb(59 130 246 / 0.7);
    }
</style>
