import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  parseImportedPreset,
  type ImportedPreset,
} from "../../../frontend/ts/storage/presets/presetImport.ts";

interface PresetFileTestConfig {
  presetFilePath: string | null;
}

interface PresetImportReport {
  filePath: string;
  fileBytes: number;
  elapsedMs: number;
  preset: ImportedPreset;
}

const rpackMapBytes = readFileSync(
  resolve(process.cwd(), "frontend/ts/rpack/rpack_map.bin"),
);

/**
 * Reads external preset file test parameters from process environment variables.
 * 프로세스 환경 변수에서 외부 프리셋 파일 테스트 매개변수를 읽는다.
 *
 * @returns Parsed configuration values. 파싱된 설정 값.
 */
function readTestConfig(): PresetFileTestConfig {
  const rawFile = process.env.LOCAL_PRESET_FILE?.trim() ?? "";
  return {
    presetFilePath: rawFile.length > 0 ? resolve(rawFile) : null,
  };
}

/**
 * Reads an external preset file from disk and parses it through {@link parseImportedPreset}.
 * 디스크에서 외부 프리셋 파일을 읽어 {@link parseImportedPreset}으로 파싱한다.
 *
 * @param filePath - Absolute or relative path to the preset file. 프리셋 파일의 절대 또는 상대 경로.
 * @returns Parsed preset report with timing and size metadata. 소요 시간과 크기 메타데이터를 포함한 파싱 리포트.
 */
export async function parseLocalPresetFile(
  filePath: string,
): Promise<PresetImportReport> {
  const resolvedPath = resolve(filePath);
  const bytes = new Uint8Array(readFileSync(resolvedPath));
  const startedAt = Date.now();
  const preset = await parseImportedPreset({
    name: basename(resolvedPath),
    data: bytes,
  });
  return {
    filePath: resolvedPath,
    fileBytes: bytes.byteLength,
    elapsedMs: Date.now() - startedAt,
    preset,
  };
}

/**
 * Formats a concise one-line summary for a completed preset import report.
 * 완료된 프리셋 가져오기 리포트의 간결한 한 줄 요약을 만든다.
 *
 * @param report - Completed preset import report. 완료된 프리셋 가져오기 리포트.
 * @returns Formatted summary string. 포맷된 요약 문자열.
 */
function formatReportSummary(report: PresetImportReport): string {
  const promptCount = report.preset.promptTemplate?.length ?? 0;
  const regexCount = report.preset.regex?.length ?? 0;
  return (
    `[local-preset-import] file=${basename(report.filePath)} ` +
    `bytes=${report.fileBytes} elapsedMs=${report.elapsedMs} ` +
    `name=${JSON.stringify(report.preset.name ?? "")} ` +
    `promptTemplate=${promptCount} regex=${regexCount}`
  );
}

beforeAll(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("rpack_map.bin")) {
      return new Response(new Uint8Array(rpackMapBytes), { status: 200 });
    }
    throw new Error(`Unexpected fetch in presetArchiveImport test: ${url}`);
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

const config = readTestConfig();

describe.skipIf(!config.presetFilePath)("user local preset file import", () => {
  it("parses LOCAL_PRESET_FILE without errors", async () => {
    if (!config.presetFilePath) {
      throw new Error("LOCAL_PRESET_FILE is not set");
    }
    const report = await parseLocalPresetFile(config.presetFilePath);
    console.info(formatReportSummary(report));
    expect(report.fileBytes).toBeGreaterThan(0);
    expect(typeof report.preset.name).toBe("string");
  });
});
