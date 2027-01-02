// @vitest-environment node

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const SERVER_ENTRY = resolve(REPO_ROOT, "backend/runtimes/node/server.ts");

const HEALTH_POLL_INTERVAL_MS = 250;
const STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

/**
 * Env vars that would point the server at a developer's real database.
 * 개발자의 실제 데이터베이스를 가리키는 환경 변수들입니다.
 */
const DATABASE_ENV_KEYS = [
  "DATABASE_URL",
  "HAEJEOK_POSTGRES_BOOTSTRAP_URL",
  "AZURE_HOST",
  "AZURE_DATABASE",
  "ORACLE_TNS_ALIAS",
  "DB_VENDOR",
];

function sleep(milliseconds: number): Promise<void> {
  return new Promise((done) => setTimeout(done, milliseconds));
}

function chunkToText(chunk: unknown): string {
  if (typeof chunk === "string") return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString("utf8");
  return String(chunk);
}

/**
 * The save directory is redirected to a throwaway path, so the server cannot
 * read a stored database configuration or a `__password` file from the repo.
 * 저장 디렉터리를 임시 경로로 돌려, 서버가 저장소의 데이터베이스 설정이나
 * `__password` 파일을 읽지 못하게 합니다.
 */
function createEnv(port: number, savePath: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of DATABASE_ENV_KEYS) delete env[key];
  env.PORT = String(port);
  env.HAEJEOK_SAVE_PATH = savePath;
  return env;
}

class ServerProcess {
  readonly baseUrl: string;
  #child: ChildProcess;
  #savePath: string;
  #chunks: string[] = [];
  #exited = false;
  #exitReason = "";

  #collect = (chunk: unknown): void => {
    this.#chunks.push(chunkToText(chunk));
  };

  #recordExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    this.#exited = true;
    this.#exitReason = `code=${code ?? "null"} signal=${signal ?? "none"}`;
  };

  private constructor(savePath: string, port: number) {
    this.#savePath = savePath;
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.#child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: REPO_ROOT,
      env: createEnv(port, savePath),
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#child.stdout?.on("data", this.#collect);
    this.#child.stderr?.on("data", this.#collect);
    this.#child.on("exit", this.#recordExit);
  }

  /**
   * Launches the node server and resolves once `/api/health` answers.
   * 노드 서버를 띄우고 `/api/health`가 응답하면 완료됩니다.
   *
   * @throws When the process exits first or never answers within
   *   {@link STARTUP_TIMEOUT_MS}; the message carries the collected output.
   *   프로세스가 먼저 종료되거나 {@link STARTUP_TIMEOUT_MS} 안에 응답이 없으면
   *   던지며, 메시지에 수집된 출력이 붙습니다.
   */
  static async start(): Promise<ServerProcess> {
    const savePath = mkdtempSync(join(tmpdir(), "risuai-boot-"));
    const port = 20_000 + Math.floor(Math.random() * 40_000);
    const server = new ServerProcess(savePath, port);
    await server.#waitUntilHealthy();
    return server;
  }

  get hasExited(): boolean {
    return this.#exited;
  }

  output(): string {
    return this.#chunks.join("");
  }

  async stop(): Promise<void> {
    if (!this.#exited) {
      this.#child.kill("SIGTERM");
      await this.#waitForExit(SHUTDOWN_TIMEOUT_MS);
      if (!this.#exited) {
        this.#child.kill("SIGKILL");
        await this.#waitForExit(2_000);
      }
    }
    rmSync(this.#savePath, { recursive: true, force: true });
  }

  async #waitUntilHealthy(): Promise<void> {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (this.#exited) {
        this.#abort();
        throw new Error(
          `Server exited before answering /api/health (${this.#exitReason})\n` +
            `--- server output ---\n${this.output()}`,
        );
      }

      const response = await fetch(`${this.baseUrl}/api/health`).catch(
        () => null,
      );
      if (response) {
        await response.arrayBuffer();
        return;
      }

      await sleep(HEALTH_POLL_INTERVAL_MS);
    }

    this.#abort();
    throw new Error(
      `Server did not answer /api/health within ${STARTUP_TIMEOUT_MS}ms\n` +
        `--- server output ---\n${this.output()}`,
    );
  }

  async #waitForExit(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.#exited && Date.now() < deadline) await sleep(25);
  }

  #abort(): void {
    if (!this.#exited) this.#child.kill("SIGKILL");
    rmSync(this.#savePath, { recursive: true, force: true });
  }
}

test(
  "server boots and answers /api/health",
  { timeout: 40_000 },
  async ({ onTestFinished }) => {
    const server = await ServerProcess.start();
    onTestFinished(() => server.stop());

    const response = await fetch(`${server.baseUrl}/api/health`);
    await response.arrayBuffer();
    expect(response.status).toBe(200);
    expect(
      server.hasExited,
      `server exited during the test\n--- server output ---\n${server.output()}`,
    ).toBe(false);
  },
);
