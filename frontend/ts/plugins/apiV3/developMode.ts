import { z } from "zod";
import { alertError } from "src/ts/gui/alert";
import { importPlugin } from "../plugins.svelte";
import { sleep } from "src/ts/util/util";

const getFileMethodSchema = z.function({
  input: [],
  output: z.promise(z.instanceof(File)),
});

interface PluginFileHandle {
  getFile: () => Promise<File>;
}

/**
 * Extracts a validated `getFile` handle from a File System Access API entry.
 * 파일 시스템 액세스 API 항목에서 검증된 `getFile` 핸들을 추출함.
 */
function readPluginFileHandle(entry: unknown): PluginFileHandle | null {
  if (entry === null || typeof entry !== "object" || !("getFile" in entry)) {
    return null;
  }
  const parsed = getFileMethodSchema.safeParse(entry.getFile);
  if (!parsed.success) return null;
  const getFile = parsed.data;
  return {
    getFile: () => Reflect.apply(getFile, entry, []),
  };
}

/**
 * Returns a picker for plugin files, or `null` when the File System Access
 * API is unsupported by the browser.
 * 플러그인 파일 선택기를 반환하며, 브라우저가 파일 시스템 액세스 API를
 * 지원하지 않으면 `null`을 반환함.
 *
 * @returns Picker function, or `null` when unsupported. 선택기 함수, 미지원 시 `null`.
 */
function getPluginFilePicker(): (() => Promise<PluginFileHandle | null>) | null {
  if (!("showOpenFilePicker" in window)) return null;
  const candidate = z.function().safeParse(window.showOpenFilePicker);
  if (!candidate.success) return null;
  const showOpenFilePicker = candidate.data;
  return async () => {
    const resolved: unknown = await Reflect.apply(showOpenFilePicker, window, [
      {
        types: [
          {
            description: "JavaScript or TypeScript Plugin File",
            accept: {
              "text/typescript": [".ts"],
              "application/javascript": [".js"],
            },
          },
        ],
      },
    ]);
    if (!Array.isArray(resolved) || resolved.length === 0) return null;
    return readPluginFileHandle(resolved[0]);
  };
}

export async function hotReloadPluginFiles() {
  const pickFile = getPluginFilePicker();
  if (!pickFile) {
    void alertError(
      "Your browser does not support the File System Access API, which is required for hot-reloading plugin files.",
    );
    return;
  }

  let fileHandle: PluginFileHandle;
  try {
    const picked = await pickFile();
    if (!picked) return;
    fileHandle = picked;
  } catch {
    return;
  }

  let lastModified = 0;
  const callback = async () => {
    try {
      const file = await fileHandle.getFile();
      if (file.lastModified === lastModified) return;

      console.log("Detected change in plugin file, reloading...");
      lastModified = file.lastModified;
      const content = await file.text();
      await importPlugin(content, {
        isHotReload: true,
        isUpdate: true,
        isTypescript: file.name.endsWith(".ts"),
      });
    } catch (e) {
      console.error("Error reading file:", e);
    }
  };

  for (;;) {
    await callback();
    await sleep(500);
  }
}
