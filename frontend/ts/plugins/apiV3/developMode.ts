import { z } from "zod";
import { alertError } from "src/ts/gui/alert";
import { importPlugin } from "../plugins.svelte";
import { sleep } from "src/ts/util/util";

interface OpenFilePickerOptions {
  types?: Array<{
    description?: string;
    accept: { [mimeType: string]: string[] };
  }>;
}

declare global {
  interface Window {
    showOpenFilePicker?: (
      options?: OpenFilePickerOptions,
    ) => Promise<FileSystemFileHandle[]>;
  }
}

const fileHandleSchema = z.instanceof(FileSystemFileHandle);

/**
 * Returns a picker for plugin files, or `null` when the File System Access
 * API is unsupported by the browser.
 * 플러그인 파일 선택기를 반환하며, 브라우저가 파일 시스템 액세스 API를
 * 지원하지 않으면 `null`을 반환함.
 *
 * @returns Picker function, or `null` when unsupported. 선택기 함수, 미지원 시 `null`.
 */
function getPluginFilePicker():
  | (() => Promise<FileSystemFileHandle | null>)
  | null {
  const showOpenFilePicker = window.showOpenFilePicker;
  if (typeof showOpenFilePicker !== "function") return null;
  return async () => {
    const handles = await showOpenFilePicker({
      types: [
        {
          description: "JavaScript or TypeScript Plugin File",
          accept: {
            "text/typescript": [".ts"],
            "application/javascript": [".js"],
          },
        },
      ],
    });
    if (handles.length === 0) return null;
    const parsed = fileHandleSchema.safeParse(handles[0]);
    return parsed.success ? parsed.data : null;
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

  let fileHandle: FileSystemFileHandle;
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
