/**
 * 极简分级日志。
 *
 * 默认 info 级别，输出与旧版保持一致（旧版全部用 console.log/warn/error）。
 * 通过 LOG_LEVEL=silent|error|warn|info|debug 调整：
 *   - silent 适合只关心接口结果的环境；
 *   - debug 会额外打印上游请求体，排障用。
 */

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

const configured = String(process.env.LOG_LEVEL || "info").trim().toLowerCase();
const threshold = LEVELS[configured] ?? LEVELS.info;

function enabled(level) {
  return threshold >= LEVELS[level];
}

export const log = {
  error: (...args) => enabled("error") && console.error(...args),
  warn: (...args) => enabled("warn") && console.warn(...args),
  info: (...args) => enabled("info") && console.log(...args),
  debug: (...args) => enabled("debug") && console.log(...args)
};

export const logLevel = configured;
