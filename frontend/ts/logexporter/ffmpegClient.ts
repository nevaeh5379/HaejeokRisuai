/**
 * Self-managed ffmpeg.wasm client.
 *
 * @ffmpeg/ffmpeg 0.12 spawns its worker from a bundle-transpiled module, and
 * with Vite's `worker.format: 'es'` that worker is a MODULE worker. A module
 * worker cannot run the classic UMD core (`importScripts` is undefined there)
 * and the fallback `import()` blob chain fails: on the UMD core it yields no
 * default export (ERROR_IMPORT_FAILURE → "failed to import ffmpeg-core.js"),
 * and the ESM core currently rejects mid-execution (ErrnoError: FS error).
 * Both were confirmed in headless Chromium runs.
 *
 * This client instead owns a tiny CLASSIC blob worker and loads the UMD core
 * via importScripts, which every browser supporting Workers handles. Only the
 * narrow API slice the Log Exporter needs is exposed, and worker replies
 * carry a log tail so load/exec failures are diagnosable.
 */

import { toBlobURL } from "@ffmpeg/util";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

const CORE_VERSION = "0.12.10";
const CORE_BASE_URL = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`;

/** How long to wait (ms) for ffmpeg.wasm to be ready before giving up. */
export const FFMPEG_LOAD_TIMEOUT_MS = 60000;

export interface FFmpegClient {
  writeFile(name: string, data: Uint8Array): Promise<void>;
  exec(args: string[]): Promise<void>;
  readFile(name: string): Promise<Uint8Array>;
  deleteFile(name: string): Promise<void>;
}

const WORKER_SOURCE = `
let core = null;
const logs = [];
const post = (m) => self.postMessage(m);
self.onmessage = async (e) => {
  const { id, type, payload } = e.data;
  try {
    switch (type) {
      case "LOAD": {
        importScripts(payload.coreURL);
        core = await self.createFFmpegCore({
          mainScriptUrlOrBlob:
            payload.coreURL + "#" + btoa(JSON.stringify({ wasmURL: payload.wasmURL })),
        });
        core.setLogger((l) => {
          logs.push(String((l && l.message) || l));
          if (logs.length > 200) logs.shift();
        });
        post({ id, type, ok: true });
        return;
      }
      case "WRITE": {
        core.FS.writeFile(payload.name, new Uint8Array(payload.data));
        post({ id, type, ok: true });
        return;
      }
      case "EXEC": {
        core.setTimeout(-1);
        core.exec(...payload.args);
        const ret = core.ret;
        core.reset();
        post({ id, type, ok: true, ret, logs: logs.slice(-40).join(String.fromCharCode(10)) });
        return;
      }
      case "READ": {
        const data = core.FS.readFile(payload.name);
        post({ id, type, ok: true, data: data.buffer }, [data.buffer]);
        return;
      }
      case "DEL": {
        try { core.FS.unlink(payload.name); } catch (_) {}
        post({ id, type, ok: true });
        return;
      }
    }
  } catch (err) {
    const tail = logs.slice(-12).join(String.fromCharCode(10));
    post({ id, type, ok: false, error: String((err && err.message) || err) + (tail ? " || ffmpeg logs: " + tail : "") });
  }
};
`;

/** Typed shape of a worker reply message. */
interface WorkerReply {
  id: number;
  type: string;
  ok: boolean;
  error?: string;
  ret?: number;
  logs?: string;
  data?: ArrayBuffer;
}

/** Validates an untrusted postMessage payload into a WorkerReply. */
function parseWorkerReply(value: unknown): WorkerReply | null {
  if (!value || typeof value !== "object") return null;
  const id = objectProperty(value, "id");
  const type = objectProperty(value, "type");
  const ok = objectProperty(value, "ok");
  if (
    typeof id !== "number" ||
    typeof type !== "string" ||
    typeof ok !== "boolean"
  ) {
    return null;
  }
  const error = objectProperty(value, "error");
  const ret = objectProperty(value, "ret");
  const logs = objectProperty(value, "logs");
  const data = objectProperty(value, "data");
  return {
    id,
    type,
    ok,
    error: typeof error === "string" ? error : undefined,
    ret: typeof ret === "number" ? ret : undefined,
    logs: typeof logs === "string" ? logs : undefined,
    data: data instanceof ArrayBuffer ? data : undefined,
  };
}

/** Throws when ffmpeg's exit code signals failure, including a log tail. */
function ensureExecSuccess(reply: WorkerReply): void {
  if (reply.ret === 0) return;
  const tail = String(reply.logs || "")
    .split("\n")
    .filter(Boolean)
    .slice(-12)
    .join(" | ");
  throw new Error(
    `ffmpeg exited with code ${reply.ret}${tail ? ": " + tail : "(no logs captured)"}`,
  );
}

interface PendingCall {
  res: (value: WorkerReply) => void;
  rej: (error: Error) => void;
}

interface WorkerHandle {
  client: FFmpegClient;
  load(config: { coreURL: string; wasmURL: string }): Promise<void>;
}

function spawnClassicWorker(): WorkerHandle {
  const worker = new Worker(
    URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" })),
  );
  let seq = 1;
  const pending = new Map<number, PendingCall>();
  worker.onmessage = (event: MessageEvent) => {
    const reply = parseWorkerReply(event.data);
    if (!reply) return; // e.g. late log frames or malformed payloads
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id);
    if (reply.ok) entry.res(reply);
    else entry.rej(new Error(reply.error || "ffmpeg worker error"));
  };
  worker.onerror = (event) => {
    const error = new Error(
      `ffmpeg worker error: ${event.message || "unknown"}`,
    );
    for (const entry of pending.values()) entry.rej(error);
    pending.clear();
  };
  const call = async (
    type: string,
    payload?: unknown,
    transfer?: Transferable[],
  ): Promise<WorkerReply> =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { res: resolve, rej: reject });
      worker.postMessage({ id, type, payload }, transfer ?? []);
    });
  return {
    client: {
      writeFile: async (name, data) => {
        await call("WRITE", { name, data: new Uint8Array(data).buffer });
      },
      exec: async (args) => {
        const reply = await call("EXEC", { args });
        ensureExecSuccess(reply);
      },
      readFile: async (name) => {
        const reply = await call("READ", { name });
        if (!reply.data) throw new Error("ffmpeg read returned no data");
        return new Uint8Array(reply.data);
      },
      deleteFile: async (name) => {
        await call("DEL", { name });
      },
    },
    load: async (config) => {
      await call("LOAD", config);
    },
  };
}

let clientPromise: Promise<FFmpegClient> | null = null;

/** Invalidates the cached client so the next call retries with a fresh worker. */
export function resetFFmpegClient(): void {
  clientPromise = null;
}

/**
 * Returns a cached (or freshly spawning) ffmpeg client. A failed load
 * invalidates the singleton so a later call can retry.
 */
export async function getFFmpeg(): Promise<FFmpegClient> {
  if (!clientPromise) {
    clientPromise = spawnAndLoad().catch((error) => {
      clientPromise = null;
      throw error;
    });
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timed = Promise.race([
    clientPromise,
    new Promise<never>((_, reject) => {
      timeout = setTimeout(
        () =>
          reject(
            new Error(
              `ffmpeg.wasm 로드 시간 초과 (${FFMPEG_LOAD_TIMEOUT_MS / 1000}초). 네트워크 상태를 확인해주세요.`,
            ),
          ),
        FFMPEG_LOAD_TIMEOUT_MS,
      );
    }),
  ]).finally(() => clearTimeout(timeout));
  return timed;
}

async function spawnAndLoad(): Promise<FFmpegClient> {
  // CDN fetches can be flaky; retry a couple of times before giving up.
  const fetchAsset = async (file: string, mime: string): Promise<string> => {
    const url = `${CORE_BASE_URL}/${file}`;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
      }
      try {
        return await toBlobURL(url, mime);
      } catch (e) {
        lastError = e;
        console.warn(
          `[logexporter] ffmpeg asset fetch failed (attempt ${attempt + 1}/3):`,
          e,
        );
      }
    }
    throw new Error(
      `Failed to fetch ffmpeg asset ${url}: ${String(lastError)}`,
    );
  };
  const [coreUrl, wasmUrl] = await Promise.all([
    fetchAsset("ffmpeg-core.js", "text/javascript"),
    fetchAsset("ffmpeg-core.wasm", "application/wasm"),
  ]);
  const handle = spawnClassicWorker();
  await handle.load({ coreURL: coreUrl, wasmURL: wasmUrl });
  return handle.client;
}