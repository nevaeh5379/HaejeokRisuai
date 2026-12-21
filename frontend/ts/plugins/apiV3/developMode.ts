import { z } from "zod";
import { alertError } from "src/ts/gui/alert";
import { importPlugin } from "../plugins.svelte";
import { sleep } from "src/ts/util/util";

// Boundary schema for the File System Access API handle returned when a
// user picks a plugin file; parsed once here, then used as a concrete type.
const fileHandleSchema = z.object({
  getFile: z.function({
    input: [],
    output: z.promise(z.instanceof(File)),
  }),
});

type PluginFileHandle = z.infer<typeof fileHandleSchema>;

/**
 * Returns a picker for plugin files, or `null` when the File System Access
 * API is unsupported by the browser.
 * 플러그인 파일 선택기를 반환하고, 브라우저가 파일 시스템 액세스 API를
 * 지원하지 않을 경우 `null`을 반환합니다.
 *
 * @returns A picker function, or `null` when unsupported. 선택기 함수이거나,
 * 지원하지 않을 경우 `null`입니다.
 */
function getPluginFilePicker(): (() => Promise<PluginFileHandle | null>) | null {
  const candidate: unknown =
    Object.getOwnPropertyDescriptor(window, "showOpenFilePicker")?.value;
  if (typeof candidate !== "function") return null;
  return async () => {
    const resolved: unknown = await Reflect.apply(candidate, window, [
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
    const parsed = z.array(fileHandleSchema).safeParse(resolved);
    if (!parsed.success || parsed.data.length === 0) return null;
    return parsed.data[0];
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
