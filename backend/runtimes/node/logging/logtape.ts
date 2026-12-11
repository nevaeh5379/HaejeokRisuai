import {
  configureSync,
  getConsoleSink,
  getLogfmtFormatter,
  isLogLevel,
  type LogLevel,
} from "@logtape/logtape";

/**
 * Environment variable that selects the server log level.
 * 서버 로그 레벨을 선택하는 환경 변수입니다.
 */
const LOG_LEVEL_ENV = "RISUAI_LOG_LEVEL";

/**
 * Log level used when the environment variable is absent or invalid.
 * 환경 변수가 없거나 잘못된 값일 때 사용하는 로그 레벨입니다.
 */
const DEFAULT_LOG_LEVEL: LogLevel = "info";

/**
 * Resolves the log level from the environment.
 * 환경에서 로그 레벨을 결정합니다.
 *
 * {@link LOG_LEVEL_ENV} wins when it names a valid level; an absent or
 * invalid value falls back to {@link DEFAULT_LOG_LEVEL}. Invalid values are
 * reported with `console.warn` because LogTape is not configured yet at this
 * point, so its own logger cannot carry the warning.
 * {@link LOG_LEVEL_ENV}이 유효한 레벨을 가리키면 그 값을 사용하고, 값이 없거나
 * 잘못된 경우 {@link DEFAULT_LOG_LEVEL}로 되돌립니다. 잘못된 값은 이 시점에
 * LogTape가 아직 설정되지 않아 로거로 경고를 실을 수 없으므로 `console.warn`
 * 으로 보고합니다.
 *
 * @returns The resolved log level. 결정된 로그 레벨입니다.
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
 * Configures server-wide LogTape logging.
 * 서버 전체 LogTape 로깅을 설정합니다.
 *
 * Records in the `["haejeok"]` category tree — the same root the frontend
 * configures — are written to a console sink at the level resolved by
 * {@link resolveLogLevel}. The sink uses the logfmt formatter so every
 * structured property a driver attaches (ids, counts, durations) is rendered
 * as a `key=value` pair instead of being invisible like with the default
 * formatter. Service and driver modules only ever call `getLogger()`;
 * following the LogTape library-first convention, the application owns
 * configuration.
 * 프론트엔드가 설정하는 것과 동일한 루트인 `["haejeok"]` 카테고리 트리의
 * 레코드가 {@link resolveLogLevel}이 결정한 레벨로 콘솔 sink에 기록됩니다.
 * sink는 logfmt 포매터를 사용하므로 드라이버가 첨부한 구조화 속성(id, 개수,
 * 소요 시간)이 기본 포매터에서는 보이지 않는 대신 `key=value` 쌍으로
 * 렌더링됩니다. 서비스와 드라이버 모듈은 `getLogger()`만 호출하며, LogTape
 * 라이브러리 우선 관례에 따라 설정은 애플리케이션이 소유합니다.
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
