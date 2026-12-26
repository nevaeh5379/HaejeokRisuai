import { readdir, readFile } from "node:fs/promises";

export type SupportedBrowser = "chromium" | "firefox";

export interface ProcessMemoryEntry {
  pid: number;
  ppid: number;
  role: string;
  cmdline: string;
  rssBytes: number;
  pssBytes: number;
  ussBytes: number;
}

export interface ProcessTreeMemory {
  rootPid: number;
  processCount: number;
  totalRssBytes: number;
  totalPssBytes: number;
  totalUssBytes: number;
  contentProcess: ProcessMemoryEntry | null;
  processes: ProcessMemoryEntry[];
}

interface ReadProcessEntryParams {
  pid: number;
  ppid: number;
  statusText: string;
  browser: SupportedBrowser;
  isRoot: boolean;
}

/**
 * Extracts a kilobyte value from a Linux `/proc` key-value text block and converts it to bytes.
 *
 * 리눅스 `/proc` 키-값 텍스트에서 킬로바이트 항목을 추출해 바이트로 변환함.
 *
 * @param content - File text from `/proc/<pid>/status` or `smaps_rollup`. `/proc/<pid>/status` 또는 `smaps_rollup` 파일 본문.
 * @param key - Field name prefix (e.g. `Rss`). 필드 이름 접두사(예: `Rss`).
 * @returns Value in bytes or 0 when absent. 바이트 단위 값(없으면 0).
 */
function parseProcKbField(content: string, key: string): number {
  const pattern = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m");
  const match = pattern.exec(content);
  if (!match?.[1]) return 0;
  return Number(match[1]) * 1024;
}

/**
 * Classifies a browser child process role from its command line.
 *
 * 브라우저 하위 프로세스의 명령줄을 바탕으로 역할을 분류함.
 *
 * @param browser - Browser engine type. 브라우저 엔진 종류.
 * @param cmdline - Process command line string. 프로세스 명령줄 문자열.
 * @param isRoot - Whether this PID is the root browser process. 루트 브라우저 프로세스 여부.
 * @returns Short human-readable process role. 짧은 프로세스 역할 문자열.
 */
function classifyProcessRole(
  browser: SupportedBrowser,
  cmdline: string,
  isRoot: boolean,
): string {
  if (isRoot) return "browser-main";
  if (browser === "chromium") {
    const typeMatch = /--type=([^\s]+)/.exec(cmdline);
    return typeMatch?.[1] ?? "helper";
  }
  if (cmdline.includes("-contentproc")) {
    const tokens = cmdline.trim().split(/\s+/);
    const lastToken = tokens[tokens.length - 1] ?? "content";
    return `content:${lastToken}`;
  }
  return "helper";
}

/**
 * Scans `/proc` on Linux to build maps of process parent IDs and raw status files.
 *
 * 리눅스 `/proc`을 스캔해 각 프로세스의 부모 PID 맵과 원본 status 텍스트 맵을 생성함.
 *
 * @returns Parent PID map and status file map. 부모 PID 맵 및 status 텍스트 맵.
 */
async function readLinuxProcSnapshot(): Promise<{
  parentMap: Map<number, number>;
  statusMap: Map<number, string>;
}> {
  const procEntries = await readdir("/proc");
  const parentMap = new Map<number, number>();
  const statusMap = new Map<number, string>();

  for (const entry of procEntries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    try {
      const statusText = await readFile(`/proc/${pid}/status`, "utf8");
      const ppidMatch = /^PPid:\s+(\d+)/m.exec(statusText);
      if (!ppidMatch?.[1]) continue;
      parentMap.set(pid, Number(ppidMatch[1]));
      statusMap.set(pid, statusText);
    } catch {
      // Process may exit while scanning /proc.
    }
  }

  return { parentMap, statusMap };
}

/**
 * Finds all PIDs in the process tree rooted at {@link rootPid}.
 *
 * {@link rootPid}를 루트로 하는 프로세스 트리의 모든 PID를 수집함.
 *
 * @param rootPid - Root process ID. 루트 프로세스 ID.
 * @param parentMap - Map of child PID to parent PID. 자식 PID에서 부모 PID로의 맵.
 * @returns Set of all PIDs in the tree including rootPid. rootPid를 포함한 트리 내 모든 PID 집합.
 */
function collectDescendantPids(
  rootPid: number,
  parentMap: ReadonlyMap<number, number>,
): Set<number> {
  const treePids = new Set<number>([rootPid]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const [pid, ppid] of parentMap.entries()) {
      if (treePids.has(ppid) && !treePids.has(pid)) {
        treePids.add(pid);
        expanded = true;
      }
    }
  }
  return treePids;
}

/**
 * Reads RSS, PSS, USS, and command line details for one Linux PID.
 *
 * 단일 리눅스 PID의 RSS, PSS, USS 및 명령줄 정보를 읽어옴.
 *
 * @param params - Process metadata and status text. 프로세스 메타데이터 및 status 본문.
 * @returns Structured process memory entry. 구조화된 프로세스 메모리 항목.
 */
async function readLinuxProcessMemoryEntry(
  params: ReadProcessEntryParams,
): Promise<ProcessMemoryEntry> {
  const { pid, ppid, statusText, browser, isRoot } = params;
  let cmdline: string;
  try {
    const rawCmdline = await readFile(`/proc/${pid}/cmdline`, "utf8");
    cmdline = rawCmdline.replace(/\0+/g, " ").trim();
  } catch {
    cmdline = "";
  }

  let rssBytes = parseProcKbField(statusText, "VmRSS");
  let pssBytes = rssBytes;
  let ussBytes = rssBytes;

  try {
    const smapsText = await readFile(`/proc/${pid}/smaps_rollup`, "utf8");
    const smapsRss = parseProcKbField(smapsText, "Rss");
    const smapsPss = parseProcKbField(smapsText, "Pss");
    const ussSum =
      parseProcKbField(smapsText, "Private_Clean") +
      parseProcKbField(smapsText, "Private_Dirty");
    if (smapsRss > 0) rssBytes = smapsRss;
    if (smapsPss > 0) pssBytes = smapsPss;
    if (ussSum > 0) ussBytes = ussSum;
  } catch {
    // Fall back to VmRSS when smaps_rollup is restricted.
  }

  return {
    pid,
    ppid,
    role: classifyProcessRole(browser, cmdline, isRoot),
    cmdline,
    rssBytes,
    pssBytes,
    ussBytes,
  };
}

/**
 * Collects RSS, PSS, and USS memory statistics for a browser process tree on Linux.
 *
 * 리눅스 환경에서 브라우저 프로세스 트리의 RSS, PSS, USS 메모리 통계를 수집함.
 *
 * @param rootPid - Root browser process ID. 루트 브라우저 프로세스 ID.
 * @param browser - Browser engine type. 브라우저 엔진 종류.
 * @returns Process tree memory snapshot or null on non-Linux systems. 프로세스 트리 메모리 스냅샷(비리눅스 환경에서는 null).
 */
export async function collectLinuxProcessTreeMemory(
  rootPid: number,
  browser: SupportedBrowser,
): Promise<ProcessTreeMemory | null> {
  if (process.platform !== "linux") return null;

  const { parentMap, statusMap } = await readLinuxProcSnapshot();
  const treePids = collectDescendantPids(rootPid, parentMap);
  const processes: ProcessMemoryEntry[] = [];

  for (const pid of treePids) {
    const statusText = statusMap.get(pid);
    if (!statusText) continue;
    processes.push(
      await readLinuxProcessMemoryEntry({
        pid,
        ppid: parentMap.get(pid) ?? 0,
        statusText,
        browser,
        isRoot: pid === rootPid,
      }),
    );
  }

  processes.sort((a, b) => b.rssBytes - a.rssBytes);

  const contentProcess =
    processes.find((proc) =>
      browser === "chromium"
        ? proc.role === "renderer"
        : proc.role === "content:tab" || proc.role.startsWith("content:"),
    ) ?? null;

  const totals = processes.reduce(
    (acc, proc) => ({
      rss: acc.rss + proc.rssBytes,
      pss: acc.pss + proc.pssBytes,
      uss: acc.uss + proc.ussBytes,
    }),
    { rss: 0, pss: 0, uss: 0 },
  );

  return {
    rootPid,
    processCount: processes.length,
    totalRssBytes: totals.rss,
    totalPssBytes: totals.pss,
    totalUssBytes: totals.uss,
    contentProcess,
    processes,
  };
}
