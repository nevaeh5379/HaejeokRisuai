import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";

interface ParsedCliArgs {
  flags: string[];
  targets: string[];
  hasConcurrencyFlag: boolean;
}

interface BucketJob {
  label: string;
  args: string[];
}

interface BucketResult {
  label: string;
  code: number;
  stdout: string;
  stderr: string;
}

const DEFAULT_WORKSPACES = [
  "shared",
  "drivers",
  "backend",
  "frontend",
] as const;

const WORKSPACE_SET = new Set<string>(DEFAULT_WORKSPACES);

const FLAGS_WITH_VALUE = new Set([
  "-c",
  "--config",
  "-f",
  "--format",
  "-o",
  "--output-file",
  "--cache-location",
  "--cache-file",
  "--cache-strategy",
  "--concurrency",
  "--env-info",
  "--ext",
  "--fix-type",
  "--global",
  "--ignore-pattern",
  "--max-warnings",
  "--parser",
  "--parser-options",
  "--plugin",
  "--rule",
  "--rulesdir",
  "--suppressions-location",
]);

/**
 * Locates the absolute path to the local ESLint CLI entry point.
 * 로컬 ESLint CLI 진입점의 절대 경로를 찾는다.
 */
function locateEslintBin(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("eslint/package.json")), "bin/eslint.js");
}

/**
 * Splits CLI arguments into ESLint flags and positional lint targets.
 * CLI 인자를 ESLint 플래그와 위치 기반 검사 대상으로 분리한다.
 */
function parseCliArgs(argv: string[]): ParsedCliArgs {
  const flags: string[] = [];
  const targets: string[] = [];
  let hasConcurrencyFlag = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      targets.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--concurrency" || arg.startsWith("--concurrency=")) {
      hasConcurrencyFlag = true;
    }
    if (!arg.startsWith("-")) {
      targets.push(arg);
      continue;
    }
    flags.push(arg);
    if (FLAGS_WITH_VALUE.has(arg) && i + 1 < argv.length) {
      i += 1;
      flags.push(argv[i]);
    }
  }

  return { flags, targets, hasConcurrencyFlag };
}

/**
 * Builds parallel ESLint jobs isolated by workspace to avoid cross-tsconfig memory thrashing.
 * 서로 다른 tsconfig 간 메모리 경합을 막기 위해 워크스페이스별로 격리된 병렬 ESLint 작업을 구성한다.
 */
function buildBucketJobs(parsed: ParsedCliArgs): BucketJob[] {
  const requestedTargets =
    parsed.targets.length > 0 ? parsed.targets : [...DEFAULT_WORKSPACES];
  const canSplitWorkspaces =
    requestedTargets.length > 1 &&
    requestedTargets.every((target) => WORKSPACE_SET.has(target));

  if (!canSplitWorkspaces) {
    return [{ label: "eslint", args: [...parsed.flags, ...requestedTargets] }];
  }

  const frontendConcurrency = availableParallelism() >= 4 ? "2" : "off";
  return requestedTargets.map((workspace) => {
    const extraFlags =
      workspace === "frontend" && !parsed.hasConcurrencyFlag
        ? ["--concurrency", frontendConcurrency]
        : [];
    return {
      label: workspace,
      args: [...parsed.flags, ...extraFlags, workspace],
    };
  });
}

/**
 * Executes a single ESLint child process and captures its buffered output.
 * 단일 ESLint 자식 프로세스를 실행하고 버퍼링된 출력을 수집한다.
 */
function runEslintBucket(
  eslintBin: string,
  job: BucketJob,
  env: NodeJS.ProcessEnv,
): Promise<BucketResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [eslintBin, ...job.args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        label: job.label,
        code: code ?? 1,
        stdout,
        stderr,
      });
    });
  });
}

/**
 * Runs ESLint across workspace buckets in parallel and reports combined results.
 * 워크스페이스 버킷별로 ESLint를 병렬 실행하고 통합 결과를 출력한다.
 */
async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  const jobs = buildBucketJobs(parsed);
  const eslintBin = locateEslintBin();
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    SVELTE_ESLINT_PARSER_EXPERIMENTAL_TS_SYS_HOOK:
      process.env.SVELTE_ESLINT_PARSER_EXPERIMENTAL_TS_SYS_HOOK ?? "1",
  };

  const results = await Promise.all(
    jobs.map((job) => runEslintBucket(eslintBin, job, childEnv)),
  );

  let failed = false;
  for (const result of results) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.code !== 0) failed = true;
  }

  if (failed) process.exitCode = 1;
}

await main();
