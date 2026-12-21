//TODO Files requiring code review
import { createWasmSqliteExecutor } from "../../../drivers/sqlite/adapters/wasmAdapter.ts";
import { createSqliteDriver } from "../../../drivers/sqlite/driver.ts";
import { StorageDriverRegistry } from "../../../shared/storage/src/driverSpi.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorage.ts";
import { createBackendApiRouter } from "../../api/router.ts";
import { attachWorkerApiServer } from "./workerServer.ts";

const registry = new StorageDriverRegistry();
const webSqliteDriver = createSqliteDriver({
  platform: "web",
  backendKind: "web-sqlite",
  createExecutor: (config) => {
    const filename =
      typeof config.filename === "string" && config.filename.trim()
        ? config.filename.trim()
        : "risuai-local.sqlite3";
    return createWasmSqliteExecutor(filename);
  },
});
registry.register(webSqliteDriver);

let activeStorage: ISqlStorage | null = null;
let initPromise: Promise<ISqlStorage> | null = null;

async function ensureStorage(): Promise<ISqlStorage> {
  if (activeStorage) return activeStorage;
  if (!initPromise) {
    initPromise = webSqliteDriver
      .createStorage({ filename: "risuai-local.sqlite3" })
      .then((storage) => {
        activeStorage = storage;
        return storage;
      })
      .finally(() => {
        initPromise = null;
      });
  }
  return initPromise;
}

const baseRouter = createBackendApiRouter({
  platform: "web",
  drivers: registry,
  getStorage: () => activeStorage,
  setStorage: async (next) => {
    if (activeStorage) await activeStorage.close().catch(() => {});
    activeStorage = next;
  },
});

attachWorkerApiServer({
  async fetch(request: Request): Promise<Response> {
    await ensureStorage();
    return baseRouter.fetch(request);
  },
  async dispatchRpc(call) {
    await ensureStorage();
    return baseRouter.dispatchRpc(call);
  },
});
