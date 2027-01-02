import {
  configureSync,
  getConsoleSink,
  getLogfmtFormatter,
  isLogLevel,
  type LogLevel,
} from "@logtape/logtape";

/** Environment variable selecting the server log level. 서버 로그 레벨을 선택하는 환경 변수. */
const LOG_LEVEL_ENV = "HAEJEOK_LOG_LEVEL";

/** Fallback log level when the env var is absent or invalid. 환경 변수가 없거나 잘못됐을 때 사용하는 기본 로그 레벨. */
const DEFAULT_LOG_LEVEL: LogLevel = "info";

/**
 * Resolves the log level from the environment, falling back to {@link DEFAULT_LOG_LEVEL}.
 * Reports invalid values via `console.warn` because LogTape is not yet configured.
 * 환경에서 로그 레벨을 결정하며 없거나 잘못된 경우 {@link DEFAULT_LOG_LEVEL}로 대체한다.
 * LogTape 설정 전이므로 잘못된 값은 `console.warn`으로 보고한다.
 *
 * @returns Resolved log level. 결정된 로그 레벨.
 */
function resolveLogLevel(): LogLevel {
  const raw = process.env[LOG_LEVEL_ENV]?.trim().toLowerCase();
  if (!raw) return DEFAULT_LOG_LEVEL;
  if (!isLogLevel(raw)) {
    console.warn(
      `[Logging] Invalid ${LOG_LEVEL_ENV} value "${raw}"; ` +
        `falling back to "${DEFAULT_LOG_LEVEL}".`,
    );
    return DEFAULT_LOG_LEVEL;
  }
  return raw;
}

/**
 * Configures server-wide LogTape logging for the `["haejeok"]` category using logfmt.
 * `["haejeok"]` 카테고리에 logfmt 포매터를 사용하는 서버 전역 LogTape 로깅을 설정한다.
 */
export function configureServerLogging(): void {
  configureSync({
    sinks: {
      console: getConsoleSink({ formatter: getLogfmtFormatter() }),
    },
    loggers: [
      {
        category: ["haejeok"],
        sinks: ["console"],
        lowestLevel: resolveLogLevel(),
      },
    ],
  });
}
