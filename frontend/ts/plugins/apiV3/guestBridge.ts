import { createDatabaseSnapshotReceiver } from "./databaseTransfer";

/** Guest-side bridge script injected into plugin iframes. */
export const GUEST_BRIDGE_SCRIPT = `
await (async function() {
    const pendingRequests = new Map();
    const createDatabaseSnapshotReceiver = (${createDatabaseSnapshotReceiver.toString()});
    const callbackRegistry = new Map();
    const callbackIdByFunction = new WeakMap();
    const proxyRefRegistry = new Map();
    const abortControllers = new Map();

    function serializeArg(arg) {
        if (typeof arg === 'function') {
            const existingId = callbackIdByFunction.get(arg);
            if (existingId) {
                return { __type: 'CALLBACK_REF', id: existingId };
            }
            const id = 'cb_' + Math.random().toString(36).substring(2);
            callbackRegistry.set(id, arg);
            callbackIdByFunction.set(arg, id);
            return { __type: 'CALLBACK_REF', id: id };
        }
        if (arg && typeof arg === 'object') {
            const refId = proxyRefRegistry.get(arg);
            if (refId) {
                return { __type: 'REMOTE_REF', id: refId };
            }
            if (arg.constructor === Object) {
                let out = null;
                for (const [key, val] of Object.entries(arg)) {
                    if (val instanceof AbortSignal) {
                        if (!out) out = { ...arg };
                        const abortId = 'abort_' + Math.random().toString(36).substring(2);

                        if (!val.aborted) {
                            val.addEventListener('abort', () => {
                                send({ type: 'ABORT_SIGNAL', abortId });
                            }, { once: true });
                        }

                        out[key] = { __type: 'ABORT_SIGNAL_REF', abortId, aborted: val.aborted };
                    }
                }
                if (out) return out;
            }
        }
        return arg;
    }

    function deserializeResult(val) {
        if (val && typeof val === 'object' && val.__type === 'REMOTE_REF') {
            const proxy = new Proxy({}, {
                get: (target, prop) => {
                    if (prop === 'then') return undefined;
                    if (prop === 'release') {
                        return () => send({ type: 'RELEASE_INSTANCE', id: val.id });
                    }
                    return (...args) => sendRequest('CALL_INSTANCE', {
                        id: val.id,
                        method: prop,
                        args: args
                    });
                }
            });
            // Store the mapping so we can serialize it back
            proxyRefRegistry.set(proxy, val.id);
            return proxy;
        }
        if (val && typeof val === 'object' && val.__type === 'CALLBACK_STREAMS') {
            //specialType, one of
            // - Response
            // - none
            const specialType = val.__specialType;
            if (specialType === 'Response') {
                return new Response(val.value, val.init);
            }
            return val.value;
        }
        return val;
    }

    function collectTransferables(obj, transferables = []) {
        if (!obj || typeof obj !== 'object') return transferables;

        if (obj instanceof ArrayBuffer ||
            obj instanceof MessagePort ||
            obj instanceof ImageBitmap ||
            (typeof OffscreenCanvas !== 'undefined' && obj instanceof OffscreenCanvas)) {
            transferables.push(obj);
        }
        else if (ArrayBuffer.isView(obj) && obj.buffer instanceof ArrayBuffer) {
            transferables.push(obj.buffer);
        }
        else if (Array.isArray(obj)) {
            obj.forEach(item => collectTransferables(item, transferables));
        }
        else if (obj.constructor === Object) {
            Object.values(obj).forEach(value => collectTransferables(value, transferables));
        }

        return transferables;
    }

    function replaceStreamsWithPorts(obj) {
        const ports = [];
        const cleanups = [];
        if (!obj || typeof obj !== 'object') return { result: obj, ports, cleanups };

        function replace(val) {
            if (!(val instanceof ReadableStream)) return val;

            const ch = new MessageChannel();
            ports.push(ch.port2);

            const reader = val.getReader();
            let credits = 0;
            let reading = false;
            let finished = false;

            function finish() {
                finished = true;
                ch.port1.onmessage = null;
                ch.port1.close();
            }

            cleanups.push(() => {
                reader.cancel().catch(() => {});
                finish();
            });

            async function pump() {
                if (reading || finished) return;
                reading = true;
                try {
                    while (credits > 0 && !finished) {
                        credits--;
                        const { done, value } = await reader.read();
                        if (finished) return;
                        if (done) { ch.port1.postMessage({ done: true }); finish(); return; }
                        ch.port1.postMessage({ done: false, value });
                    }
                } catch (e) {
                    try { ch.port1.postMessage({ done: true, error: e.message }); } catch(_) {}
                    finish();
                } finally {
                    reading = false;
                }
            }

            ch.port1.onmessage = (e) => {
                if (e.data?.cancel) {
                    reader.cancel();
                    finish();
                } else if (e.data?.pull) {
                    credits++;
                    pump();
                }
            };

            return { __type: 'STREAM_PORT', portIndex: ports.length - 1 };
        }

        if (obj instanceof ReadableStream) return { result: replace(obj), ports, cleanups };
        if (obj.constructor === Object) {
            const out = {};
            for (const k of Object.keys(obj)) out[k] = replace(obj[k]);
            return { result: out, ports, cleanups };
        }

        return { result: obj, ports, cleanups };
    }

    function reconstructStreamsFromPorts(obj, ports) {
        if (!obj || typeof obj !== 'object') return obj;

        function reconstruct(val) {
            if (!val || val.__type !== 'STREAM_PORT' || typeof val.portIndex !== 'number') return val;

            const port = ports[val.portIndex];
            if (!port) throw new Error('Stream port at index ' + val.portIndex + ' not received');

            return new ReadableStream({
                start(controller) {
                    port.onmessage = (e) => {
                        if (e.data.done) {
                            if (e.data.error) controller.error(new Error(e.data.error));
                            else controller.close();
                            port.onmessage = null;
                            port.close();
                        } else {
                            controller.enqueue(e.data.value);
                        }
                    };
                },
                pull() {
                    port.postMessage({ pull: true });
                },
                cancel() {
                    port.postMessage({ cancel: true });
                    port.onmessage = null;
                    port.close();
                }
            });
        }

        if (obj.__type === 'STREAM_PORT') return reconstruct(obj);
        if (obj.constructor === Object) {
            const out = {};
            for (const k of Object.keys(obj)) out[k] = reconstruct(obj[k]);
            return out;
        }

        return obj;
    }

    const MAX_GUEST_CHAR_SNAPSHOTS = 2;
    const MAX_GUEST_CHAT_SNAPSHOTS = 4;
    const guestCharSnapshots = new Map();
    const guestChatSnapshots = new Map();
    const SNAPSHOT_READ_METHODS = new Set([
        'getCharacter',
        'getChar',
        'getCharacterFromIndex',
        'getChatFromIndex'
    ]);
    const SNAPSHOT_MUTATE_METHODS = new Set([
        'setCharacter',
        'setChar',
        'setCharacterToIndex',
        'setChatToIndex',
        'sendChat',
        'setDatabase',
        'setDatabaseLite',
        'setDatabaseFull'
    ]);

    function setGuestLru(map, key, value, maxSize) {
        map.delete(key);
        map.set(key, value);
        while (map.size > maxSize) {
            const oldest = map.keys().next().value;
            if (oldest === undefined) break;
            map.delete(oldest);
        }
    }

    function clearGuestSnapshots() {
        guestCharSnapshots.clear();
        guestChatSnapshots.clear();
    }

    function collectGuestSnapshotKeys() {
        const keys = [];
        for (const key of guestCharSnapshots.keys()) keys.push(key);
        for (const key of guestChatSnapshots.keys()) keys.push(key);
        return keys;
    }

    function resolveGuestSnapshotHit(hit) {
        if (!hit) return { found: false, value: undefined };
        if (hit.kind === 'char') {
            const cached = guestCharSnapshots.get(hit.key);
            if (!cached) return { found: false, value: undefined };
            setGuestLru(guestCharSnapshots, hit.key, cached, MAX_GUEST_CHAR_SNAPSHOTS);
            const value = cached.chatPage === hit.chatPage ? cached : { ...cached, chatPage: hit.chatPage };
            return { found: true, value };
        }
        if (hit.kind === 'chat') {
            const cached = guestChatSnapshots.get(hit.key);
            if (!cached) return { found: false, value: undefined };
            setGuestLru(guestChatSnapshots, hit.key, cached, MAX_GUEST_CHAT_SNAPSHOTS);
            return { found: true, value: cached };
        }
        if (hit.kind === 'charChat') {
            const cachedChar = guestCharSnapshots.get(hit.key);
            if (!cachedChar || !Array.isArray(cachedChar.chats)) return { found: false, value: undefined };
            setGuestLru(guestCharSnapshots, hit.key, cachedChar, MAX_GUEST_CHAR_SNAPSHOTS);
            return { found: true, value: cachedChar.chats[hit.chatIndex] ?? null };
        }
        return { found: false, value: undefined };
    }

    function storeGuestSnapshot(store, value) {
        if (!store || !value || typeof value !== 'object') return;
        if (store.kind === 'char') {
            setGuestLru(guestCharSnapshots, store.key, value, MAX_GUEST_CHAR_SNAPSHOTS);
        } else if (store.kind === 'chat') {
            setGuestLru(guestChatSnapshots, store.key, value, MAX_GUEST_CHAT_SNAPSHOTS);
        }
    }

    function send(payload, transferables = []) {
        window.parent.postMessage(payload, '*', transferables);
    }

    function sendRequest(type, payload) {
        return new Promise((resolve, reject) => {
            const reqId = Math.random().toString(36).substring(7);
            const rawArgs = payload.args ? payload.args.slice() : undefined;
            pendingRequests.set(reqId, { resolve, reject, method: payload.method, args: rawArgs });


            if (payload.args) {
                payload.args = payload.args.map(serializeArg);
            }

            const message = { type: type, reqId: reqId, ...payload };
            const transferables = collectTransferables(message);
            send(message, transferables);
        });
    }

    
    
    
    window.addEventListener('message', async (event) => {
        if (event.source !== window.parent) return;

        const data = event.data;
        if (!data) return;


        if (data.type === 'DATABASE_PART' && data.reqId) {
            if (event.source !== window.parent) return;
            const req = pendingRequests.get(data.reqId);
            if (!req) {
                for (const port of event.ports) { port.postMessage({ cancel: true }); port.close(); }
                return;
            }
            try {
                if (!req.databaseSnapshot) req.databaseSnapshot = createDatabaseSnapshotReceiver();
                for (const operation of data.databaseOps) {
                    if (operation[0] === 'stream') {
                        operation[0] = 'native';
                        operation[2] = reconstructStreamsFromPorts({ __type: 'STREAM_PORT', portIndex: operation[2] }, event.ports);
                    }
                }
                req.databaseSnapshot.apply(data.databaseOps);
            } catch (e) {
                req.databaseSnapshot?.abort();
                req.reject(e);
                pendingRequests.delete(data.reqId);
            }
        }

        else if (data.type === 'RESPONSE' && data.reqId) {
            const req = pendingRequests.get(data.reqId);
            if (req) {
                if (data.error) {
                    req.databaseSnapshot?.abort();
                    req.reject(new Error(data.error));
                }
                else if (data.snapshotHit) {
                    const hit = resolveGuestSnapshotHit(data.snapshotHit);
                    if (hit.found) {
                        req.resolve(hit.value);
                    } else {
                        // Cache evicted while request was in flight: retry without snapshotKeys.
                        const retryPayload = { method: req.method, args: req.args };
                        sendRequest('CALL_ROOT', retryPayload).then(req.resolve, req.reject);
                    }
                }
                else {
                    try {
                        if (data.snapshotStore) {
                            storeGuestSnapshot(data.snapshotStore, data.result);
                            req.resolve(data.result);
                        } else {
                            const result = reconstructStreamsFromPorts(
                                data.databaseSnapshot ? (req.databaseSnapshot ? req.databaseSnapshot.finish() : {}) : data.result,
                                event.ports);
                            req.resolve(deserializeResult(result));
                        }
                    } catch (e) {
                        req.databaseSnapshot?.abort();
                        req.reject(e);
                    }
                }
                pendingRequests.delete(data.reqId);
            }
        }

        else if (data.type === 'EXECUTE_CODE' && data.reqId) {
            const response = { type: 'EXEC_RESULT', reqId: data.reqId };
            try {
                const result = await eval('(async () => {' + data.code + '})()');
                response.result = result;
            } catch (e) {
                response.error = e.message || String(e);
            }
            send(response);
        }

        else if (data.type === 'ABORT_SIGNAL' && data.abortId) {
            const controller = abortControllers.get(data.abortId);
            if (controller) {
                controller.abort();
                abortControllers.delete(data.abortId);
            }
        }

        else if (data.type === 'INVOKE_CALLBACK' && data.id) {
            const fn = callbackRegistry.get(data.id);
            const response = { type: 'CALLBACK_RETURN', reqId: data.reqId };
            const usedAbortIds = [];
            let transferables = [];
            let streamCleanups = [];

            const rollbackStreams = () => {
                for (const cleanup of streamCleanups) {
                    try { cleanup(); } catch(_) {}
                }
                streamCleanups = [];
            };

            try {
                if (!fn) throw new Error("Callback not found or released");
                const deserializedArgs = (data.args || []).map(function(a) {
                    if (a && typeof a === 'object' && a.__type === 'ABORT_SIGNAL_REF') {
                        const controller = new AbortController();
                        abortControllers.set(a.abortId, controller);
                        usedAbortIds.push(a.abortId);
                        if (a.aborted) { controller.abort(); }
                        return controller.signal;
                    }
                    return a;
                });
                const result = await fn(...deserializedArgs);
                response.result = result;
                const { result: streamResult, ports: streamPorts, cleanups } = replaceStreamsWithPorts(response.result);
                response.result = streamResult;
                streamCleanups = cleanups;
                transferables = collectTransferables(response, streamPorts);
            } catch (e) {
                rollbackStreams();
                delete response.result;
                response.error = (e && e.message) || String(e || "Guest callback error");
            }
            // Clean up abort controllers after callback completes
            for (const id of usedAbortIds) {
                abortControllers.delete(id);
            }
            try {
                send(response, transferables);
            } catch (e) {
                rollbackStreams();
                try {
                    send({
                        type: 'CALLBACK_RETURN',
                        reqId: data.reqId,
                        error: 'Failed to post message to parent: ' + ((e && e.message) || String(e || "Unknown error"))
                    });
                } catch(_) {}
            }
        }
    });





    const propertyCache = new Map();

    window.risuai = new Proxy({}, {
        get: (target, prop) => {
            if (propertyCache.has(prop)) {
                return propertyCache.get(prop);
            }
            if (SNAPSHOT_MUTATE_METHODS.has(prop)) {
                return (...args) => {
                    clearGuestSnapshots();
                    return sendRequest('CALL_ROOT', { method: prop, args: args });
                };
            }
            if (SNAPSHOT_READ_METHODS.has(prop)) {
                return (...args) => {
                    const snapshotKeys = collectGuestSnapshotKeys();
                    const payload = snapshotKeys.length > 0
                        ? { method: prop, args: args, snapshotKeys }
                        : { method: prop, args: args };
                    return sendRequest('CALL_ROOT', payload);
                };
            }
            return (...args) => sendRequest('CALL_ROOT', { method: prop, args: args });
        }
    });
    window.Risuai = window.risuai;

    try {
        // Initialize cached properties
        const propsToInit = await window.risuai._getPropertiesForInitialization();
        console.log('Initializing risuai properties:', JSON.stringify(propsToInit.list));
        for (let i = 0; i < propsToInit.list.length; i++) {
            const key = propsToInit.list[i];
            const value = propsToInit[key];
            propertyCache.set(key, value);
        }

        // Initialize aliases
        const aliases = await window.risuai._getAliases();
        const aliasKeys = Object.keys(aliases);
        for (let i = 0; i < aliasKeys.length; i++) {
            const aliasKey = aliasKeys[i];
            const childrens = Object.keys(aliases[aliasKey]);
            const aliasObj = {};
            for (let j = 0; j < childrens.length; j++) {
                const childKey = childrens[j];
                aliasObj[childKey] = risuai[aliases[aliasKey][childKey]];
            }
            propertyCache.set(aliasKey, aliasObj);
        }

        // Initialize helper functions defined in the guest

        propertyCache.set('unwarpSafeArray', async (safeArray) => {
            const length = await safeArray.length();
            const result = [];
            for (let i = 0; i < length; i++) {
                const item = await safeArray.at(i);
                result.push(item);
            }
            return result;
        });
    } catch (e) {
        console.error('Failed to initialize risuai properties:', e);
    }

    window.initOldApiGlobal = () => {
        const keys = risuai._getOldKeys()
        for(const key of keys){
            window[key] = risuai[key];
        }
    }

    Object.freeze(window.postMessage);
})();
`;
