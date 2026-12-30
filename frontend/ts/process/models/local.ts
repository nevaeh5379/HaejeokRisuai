import { PRESET_SETTING_KEYS, createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { invoke } from "@tauri-apps/api/core";
import * as path from "@tauri-apps/api/path";
import { exists, readTextFile } from "@tauri-apps/plugin-fs";
import { alertClear, alertWait } from "src/ts/gui/alert";
import { z } from "zod";

import { sleep } from "src/ts/util/util";

/** Validates the local Python server key response at the HTTP boundary. */
const localKeyResponseSchema = z.strictObject({ dir: z.string() });

/** Validates the llama.cpp tokenize endpoint response at the HTTP boundary. */
const tokenizeResponseSchema = z.array(z.number());

let initPython = false;

async function installPython() {
  if (initPython) return;

  initPython = true;
  const appDir = await path.appDataDir();
  const completedPath = await path.join(appDir, "python", "completed.txt");
  if (await exists(completedPath)) {
    alertWait("Python is already installed, skipping");
  } else {
    alertWait("Installing Python");
    await invoke("install_python", {
      path: appDir,
    });
    alertWait("Installing Pip");
    await invoke("install_pip", {
      path: appDir,
    });
    alertWait("Rewriting requirements");
    await invoke("post_py_install", {
      path: appDir,
    });

    alertClear();
  }
  const dependencies = [
    "pydantic",
    "scikit-build",
    "scikit-build-core",
    "pyproject_metadata",
    "pathspec",
    "llama-cpp-python",
    "uvicorn[standard]",
    "fastapi",
  ];
  for (const dep of dependencies) {
    alertWait("Installing Python Dependencies (" + dep + ")");
    await invoke("install_py_dependencies", {
      path: appDir,
      dependency: dep,
    });
  }

  await invoke("run_py_server", {
    pyPath: appDir,
  });
  await sleep(4000);
  alertClear();
  return;
}

async function readLocalKeyFile(): Promise<string> {
  const response = await fetch("http://localhost:10026/");
  const keyJson: unknown = await response.json();
  const parsed = localKeyResponseSchema.parse(keyJson);
  return await readTextFile(parsed.dir);
}

async function getLocalKey(retry = true): Promise<string> {
  try {
    return await readLocalKeyFile();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!retry) {
      throw new Error(`Error when getting local key: ${message}`, {
        cause: error,
      });
    }

    //if is cors error
    if (
      message.includes("NetworkError when attempting to fetch resource.") ||
      message.includes("Failed to fetch")
    ) {
      await installPython();
      return await getLocalKey(false);
    }
    throw new Error(`Error when getting local key: ${message}`, {
      cause: error,
    });
  }
}

export async function tokenizeGGUFModel(prompt: string): Promise<number[]> {
  const key = await getLocalKey();
  const sql = await getSqlStorage();
  const active = await sql.preset.active.get();
  let targetId = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first[0]?.id ?? null;
  }
  const raw = targetId
    ? await sql.preset.read(
        targetId,
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
      )
    : null;
  const settings = raw ? createPresetSettings(raw) : createPresetSettings();
  const modelPath = settings.aiModel.replace("local_", "");
  const b = await fetch("http://localhost:10026/llamacpp/tokenize", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-risu-auth": key,
    },
    body: JSON.stringify({
      prompt: prompt,
      n_ctx: settings.maxContext,
      model_path: modelPath,
    }),
  });

  const tokens: unknown = await b.json();
  return tokenizeResponseSchema.parse(tokens);
}