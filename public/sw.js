self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.delete("risuCache").then(() => self.clients.claim()),
  );
});

const downloadStreams = new Map();
// The page fires the /sw/download request right after posting the
// REGISTER_STREAM_DOWNLOAD message. The two cross the same IPC boundary in
// either order, so a fetch that arrives before its registration must wait
// briefly — otherwise the browser downloads an empty/404 body and the user
// sees a silent empty backup file. Unknown/expired ids simply pay a short
// delay before the 404 (an acceptable cost for a rare path).
const PENDING_REGISTER_GRACE_MS = 1500;

function waitForStreamRegistration(id) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const poll = () => {
      if (downloadStreams.has(id)) return resolve(true);
      if (Date.now() - startedAt >= PENDING_REGISTER_GRACE_MS) {
        return resolve(false);
      }
      setTimeout(poll, 25);
    };
    poll();
  });
}

// Generation completions surfaced to the user from either side:
//  - the page (toast/in-app) records handled ids via CHAT_RESPONSE_HANDLED
//  - this worker records ids it showed a push notification for
// Both sides consult the record so a completion never notifies twice (once
// as a background push and again when the user returns to the tab).
const handledChatResponseIds = new Map();
const HANDLED_CHAT_RESPONSE_TTL_MS = 10 * 60 * 1000;
const HANDLED_CHAT_RESPONSE_CACHE = "risu-chat-response-handled-v1";
const MAX_HANDLED_CHAT_RESPONSES = 128;

function handledChatResponseRequest(generationId) {
  const url = new URL(
    `/sw/chat-response-handled/${encodeURIComponent(generationId)}`,
    self.location.origin,
  );
  return new Request(url.href);
}

function rememberHandledChatResponseInMemory(
  generationId,
  shownAt = Date.now(),
) {
  if (!generationId) return;
  handledChatResponseIds.set(generationId, shownAt);
  if (handledChatResponseIds.size > MAX_HANDLED_CHAT_RESPONSES) {
    const oldest = handledChatResponseIds.keys().next().value;
    if (oldest !== undefined) handledChatResponseIds.delete(oldest);
  }
}

function pruneHandledChatResponsesInMemory() {
  const cutoff = Date.now() - HANDLED_CHAT_RESPONSE_TTL_MS;
  for (const [id, shownAt] of handledChatResponseIds) {
    if (shownAt < cutoff) handledChatResponseIds.delete(id);
  }
}

// Keep the in-memory fast path bounded across long-lived workers. Persistent
// entries are pruned whenever a new completion is recorded.
setInterval(pruneHandledChatResponsesInMemory, HANDLED_CHAT_RESPONSE_TTL_MS);

async function prunePersistedHandledChatResponses(cache) {
  const cutoff = Date.now() - HANDLED_CHAT_RESPONSE_TTL_MS;
  const retained = [];
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    const shownAt = Number(await response?.text());
    if (!Number.isFinite(shownAt) || shownAt < cutoff) {
      await cache.delete(request);
      continue;
    }
    retained.push({ request, shownAt });
  }
  retained.sort((a, b) => a.shownAt - b.shownAt);
  for (const entry of retained.slice(0, -MAX_HANDLED_CHAT_RESPONSES)) {
    await cache.delete(entry.request);
  }
}

async function rememberHandledChatResponse(generationId) {
  if (!generationId) return;
  const shownAt = Date.now();
  rememberHandledChatResponseInMemory(generationId, shownAt);
  try {
    const cache = await caches.open(HANDLED_CHAT_RESPONSE_CACHE);
    await cache.put(
      handledChatResponseRequest(generationId),
      new Response(String(shownAt), {
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
    );
    await prunePersistedHandledChatResponses(cache);
  } catch {}
}

async function hasHandledChatResponse(generationId) {
  if (!generationId) return false;
  pruneHandledChatResponsesInMemory();
  if (handledChatResponseIds.has(generationId)) return true;

  try {
    const cache = await caches.open(HANDLED_CHAT_RESPONSE_CACHE);
    const request = handledChatResponseRequest(generationId);
    const response = await cache.match(request);
    if (response) {
      const shownAt = Number(await response.text());
      if (
        Number.isFinite(shownAt) &&
        shownAt >= Date.now() - HANDLED_CHAT_RESPONSE_TTL_MS
      ) {
        rememberHandledChatResponseInMemory(generationId, shownAt);
        return true;
      }
      await cache.delete(request);
    }
  } catch {}

  try {
    const notifications = await self.registration.getNotifications({
      tag: `chat-response:${generationId}`,
    });
    if (notifications.length > 0) {
      await rememberHandledChatResponse(generationId);
      return true;
    }
  } catch {}
  return false;
}

self.addEventListener("push", (event) => {
  let payload = null;
  try {
    payload = event.data?.json();
  } catch {
    try {
      payload = { body: event.data?.text() };
    } catch {}
  }
  if (payload?.type !== "chat-response" || !payload.body) return;
  event.waitUntil(
    (async () => {
      // The page may have already surfaced this completion before being
      // suspended; it records handled generation ids via postMessage and
      // the push handler checks its own record before showing.
      if (
        payload.generationId &&
        (await hasHandledChatResponse(payload.generationId))
      ) {
        return;
      }

      await self.registration.showNotification(payload.title || "RisuAI", {
        body: payload.body,
        tag: payload.generationId
          ? `chat-response:${payload.generationId}`
          : "chat-response",
        renotify: true,
        data: { chatId: payload.chatId, characterId: payload.characterId },
      });
      await rememberHandledChatResponse(payload.generationId);
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of clients) {
        try {
          client.postMessage({
            type: "OPEN_CHAT",
            chatId: data.chatId,
            characterId: data.characterId,
          });
        } catch {}
        if (client.focus) await client.focus().catch(() => {});
        return;
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow("/").catch(() => {});
      }
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "CHAT_RESPONSE_HANDLED") {
    event.waitUntil(rememberHandledChatResponse(event.data.generationId));
    return;
  }
  if (event.data?.type === "QUERY_CHAT_RESPONSE_SHOWN") {
    // A pending push notification for this generation means the user has
    // already been told outside the page; the page must stay silent.
    event.waitUntil(
      hasHandledChatResponse(event.data.generationId).then((shown) => {
        try {
          const port = event.ports?.[0];
          if (port) {
            port.postMessage({
              type: "CHAT_RESPONSE_SHOWN",
              shown,
            });
            port.close?.();
          }
          event.source?.postMessage({
            type: "CHAT_RESPONSE_SHOWN",
            shown,
          });
        } catch {}
      }),
    );
    return;
  }
  if (event.data?.type === "REGISTER_STREAM_DOWNLOAD") {
    const { id, filename } = event.data;
    const streamPort = event.ports?.[0];
    if (streamPort && id) {
      const readable = new ReadableStream({
        start(controller) {
          streamPort.onmessage = (e) => {
            if (e.data?.done)
            // The producer finished writing. Closing the
            // stream flushes the buffered chunks; the entry
            // must STAY in downloadStreams until the download
            // request actually consumes it (the /sw/download
            // handler deletes it). Deleting here raced the
            // browser's download request and produced silent
            // empty backup files.
            {
              try {
                controller.close();
              } catch {}
            } else if (e.data?.error) {
              try {
                controller.error(new Error(e.data.error));
              } catch {}
              try {
                streamPort.close();
              } catch {}
              downloadStreams.delete(id);
            } else if (
              e.data instanceof Uint8Array ||
              e.data instanceof ArrayBuffer
            ) {
              const chunk =
                e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : e.data;
              controller.enqueue(chunk);
            }
          };
        },
        cancel() {
          try {
            streamPort.postMessage({ cancel: true });
          } catch {}
          try {
            streamPort.close();
          } catch {}
          downloadStreams.delete(id);
        },
      });
      downloadStreams.set(id, { readable, filename });
    }
  }
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const path = url.pathname.split("/");
  if (path[1] === "sw") {
    try {
      switch (path[2]) {
        case "download": {
          const id = url.searchParams.get("id");
          event.respondWith(
            (async () => {
              // Wait out the register/fetch race described above.
              if (!(await waitForStreamRegistration(id))) {
                return new Response("Download stream not found or expired", {
                  status: 404,
                });
              }

              const item = downloadStreams.get(id);
              if (!item) {
                return new Response("Download stream not found or expired", {
                  status: 404,
                });
              }

              downloadStreams.delete(id);
              const rawFilename = item.filename || "backup.bin";
              const encodedFilename = encodeURIComponent(rawFilename);
              return new Response(item.readable, {
                headers: {
                  "Content-Type": "application/octet-stream",
                  "Content-Disposition": `attachment; filename="${rawFilename.replace(/"/g, "")}"; filename*=UTF-8''${encodedFilename}`,
                  "Cache-Control": "no-store",
                },
              });
            })(),
          );
          break;
        }
        case "check": {
          let targetUrl = url;
          const headers = event.request.headers;
          const headerUrl = headers.get("x-register-url");
          if (headerUrl) targetUrl.pathname = decodeURIComponent(headerUrl);

          event.respondWith(checkCache(targetUrl));
          break;
        }
        case "img": {
          event.respondWith(getSource(url, event.request));
          break;
        }
        case "register": {
          let targetUrl = url;
          const headers = event.request.headers;
          const headerUrl = headers.get("x-register-url");
          if (headerUrl) targetUrl.pathname = decodeURIComponent(headerUrl);

          const noContentType = headers.get("x-no-content-type") === "true";
          const customContentType =
            headers.get("content-type") || headers.get("x-content-type");
          event.respondWith(
            registerCache(
              targetUrl,
              event.request.arrayBuffer(),
              noContentType,
              customContentType,
            ),
          );
          break;
        }
        case "init": {
          event.respondWith(new Response("v3"));
          break;
        }
        case "share": {
          event.respondWith(
            (async () => {
              const formData = await event.request.formData();
              /**
               * @type {File}
               */
              const character = formData.get("character");
              const preset = formData.get("preset");
              const module = formData.get("module");
              if (character) {
                const buf = await character.arrayBuffer();
                await registerCache(`/sw/share/character`, buf, true);
                return Response.redirect("/#share_character", 303);
              }
              if (preset) {
                const buf = await preset.arrayBuffer();
                await registerCache(`/sw/share/preset`, buf, true);
                return Response.redirect("/#share_preset", 303);
              }
              if (module) {
                const buf = await module.arrayBuffer();
                await registerCache(`/sw/share/module`, buf, true);
                return Response.redirect("/#share_module", 303);
              }
              return Response.redirect("/", 303);
            })(),
          );
          break;
        }
        default: {
          event.respondWith(new Response(path[2]));
        }
      }
    } catch (error) {
      event.respondWith(new Response(`${error}`));
    }
  }

  if (path[1] === "tf") {
    event.respondWith(
      new Response("Cannot find resource from cache", {
        status: 404,
      }),
    );
  }
});

async function checkCache(url) {
  const cache = await caches.open("risuCache");

  if (url.pathname.startsWith("/sw/check")) {
    url.pathname = "/sw/img" + url.pathname.slice(9);
    return new Response(
      JSON.stringify({
        able: !!(await cache.match(url)),
      }),
    );
  }

  return new Response(
    JSON.stringify({
      able: !!(await cache.match(url)),
    }),
  );
}

function hexToKey(hex) {
  try {
    let str = "";
    for (let i = 0; i < hex.length; i += 2) {
      str += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
    }

    return str;
  } catch (e) {
    return "";
  }
}

function getMimeFromPath(path) {
  const ext = path.split("?")[0].split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    case "avif":
      return "image/avif";
    case "webm":
      return "video/webm";
    case "mp4":
      return "video/mp4";
    case "mkv":
      return "video/x-matroska";
    case "mov":
      return "video/quicktime";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "ogg":
      return "audio/ogg";
    case "flac":
      return "audio/flac";
    case "aac":
      return "audio/aac";
    default:
      return "application/octet-stream";
  }
}

async function getSource(url, request) {
  const cache = await caches.open("risuCache");
  const cached = await cache.match(url);
  if (!cached) return new Response("Not found", { status: 404 });

  const rangeHeader = request?.headers?.get("range");
  if (rangeHeader) {
    const buffer = await cached.arrayBuffer();
    const total = buffer.byteLength;
    const parts = rangeHeader.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;

    if (!isNaN(start) && start < total) {
      const chunkEnd = Math.min(end, total - 1);
      const slice = buffer.slice(start, chunkEnd + 1);
      const headers = new Headers(cached.headers);
      headers.set("Content-Range", `bytes ${start}-${chunkEnd}/${total}`);
      headers.set("Content-Length", slice.byteLength.toString());
      headers.set("Accept-Ranges", "bytes");
      return new Response(slice, {
        status: 206,
        statusText: "Partial Content",
        headers,
      });
    }
  }

  const headers = new Headers(cached.headers);
  headers.set("Accept-Ranges", "bytes");
  return new Response(cached.body, {
    status: 200,
    headers,
  });
}

async function check() {}

async function registerCache(
  urlr,
  buffer,
  noContentType = false,
  customContentType = null,
) {
  const cache = await caches.open("risuCache");
  const url = new URL(urlr);
  if (!noContentType) {
    let path = url.pathname.split("/");
    path[2] = "img";
    url.pathname = path.join("/");
  }
  const buf = new Uint8Array(await buffer);
  if (buf.byteLength === 0) {
    return new Response("Empty asset buffer", { status: 400 });
  }
  let contentType = customContentType;
  if (!contentType && !noContentType) {
    const rawHex = url.pathname.split("/").pop() || "";
    const decodedKey = hexToKey(rawHex);
    contentType = getMimeFromPath(decodedKey || url.pathname);
  }
  let headers = {
    "cache-control": "max-age=604800",
    "accept-ranges": "bytes",
    "content-type": contentType || "application/octet-stream",
  };
  if (noContentType) delete headers["content-type"];

  await cache.put(
    url,
    new Response(buf, {
      headers,
    }),
  );
  return new Response(
    JSON.stringify({
      done: true,
    }),
  );
}
