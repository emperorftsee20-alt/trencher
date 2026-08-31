type Level = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const MIN: number = ORDER[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? ORDER.info;

/**
 * Keys whose values must never reach the log stream. Provider adapters build
 * their request context objects from raw options, so redact defensively.
 */
const SECRET_KEY = /(key|token|secret|password|authorization|bearer|private)/i;

/**
 * A credential is always a string. Counters like `tokens` or `withTokens` match
 * the defensive key pattern above, and redacting them turned operational stats
 * into `[redacted]` — so numbers and booleans pass through unchanged.
 */
function isSecretish(key: string, value: unknown): boolean {
  if (!SECRET_KEY.test(key)) return false;
  return typeof value !== 'number' && typeof value !== 'boolean';
}

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[deep]';
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSecretish(k, v) ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

function emit(level: Level, scope: string, message: string, meta?: Record<string, unknown>): void {
  if (ORDER[level] < MIN) return;
  const line = {
    t: new Date().toISOString(),
    level,
    scope,
    message,
    ...(meta ? { meta: redact(meta) as Record<string, unknown> } : {}),
  };
  const text = JSON.stringify(line);
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(sub: string): Logger;
}

export function logger(scope: string): Logger {
  return {
    debug: (m, meta) => emit('debug', scope, m, meta),
    info: (m, meta) => emit('info', scope, m, meta),
    warn: (m, meta) => emit('warn', scope, m, meta),
    error: (m, meta) => emit('error', scope, m, meta),
    child: (sub) => logger(`${scope}:${sub}`),
  };
}

/** Turn an unknown thrown value into something safe to log or display. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}
