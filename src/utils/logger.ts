import { AsyncLocalStorage } from 'async_hooks';

export interface LogContext {
  urc?: string;
  clientTimestamp?: string;
}

export const logContextStorage = new AsyncLocalStorage<LogContext>();

export function getLogContext(): LogContext | undefined {
  return logContextStorage.getStore();
}

export interface ScopedLogger {
  info(message: string, meta?: any): void;
  warn(message: string, meta?: any): void;
  error(message: string, error?: any): void;
  debug(message: string, meta?: any): void;
  child(...subSegments: string[]): ScopedLogger;
}

function formatMeta(meta: any): string {
  if (meta === undefined || meta === null) return '';
  if (meta instanceof Error) {
    const errorObj: Record<string, any> = {
      message: meta.message,
      name: meta.name,
      stack: meta.stack,
    };
    // Include AWS / Cloudflare R2 S3 SDK metadata if present
    if ((meta as any).$metadata) errorObj.$metadata = (meta as any).$metadata;
    if ((meta as any).$fault) errorObj.$fault = (meta as any).$fault;
    if ((meta as any).Code) errorObj.Code = (meta as any).Code;
    return ` :: ${JSON.stringify(errorObj, null, 2)}`;
  }
  if (typeof meta === 'object') {
    try {
      return ` :: ${JSON.stringify(meta, null, 2)}`;
    } catch {
      return ` :: [Object]`;
    }
  }
  return ` :: ${meta}`;
}

function logOutput(level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG', scope: string, message: string, meta?: any): void {
  if (process.env.NODE_ENV === 'test' && !process.env.DEBUG_TESTS) {
    return;
  }

  const timestamp = new Date().toISOString();
  const context = logContextStorage.getStore();
  const contextPrefix = context?.urc
    ? ` [urc: ${context.urc}${context.clientTimestamp ? ` | ts: ${context.clientTimestamp}` : ''}]`
    : '';
  const formattedScope = scope ? ` [${scope}]` : '';
  const formattedMeta = formatMeta(meta);
  const logLine = `[${level}] [${timestamp}]${contextPrefix}${formattedScope} :: ${message}${formattedMeta}`;

  switch (level) {
    case 'INFO':
      console.log(logLine);
      break;
    case 'WARN':
      console.warn(logLine);
      break;
    case 'ERROR':
      console.error(logLine);
      break;
    case 'DEBUG':
      if (process.env.NODE_ENV === 'development') {
        console.debug(logLine);
      }
      break;
  }
}

export const logger = {
  scoped(...segments: string[]): ScopedLogger {
    const scopeStr = segments.filter(Boolean).join(' :: ');
    return {
      info(message: string, meta?: any) {
        logOutput('INFO', scopeStr, message, meta);
      },
      warn(message: string, meta?: any) {
        logOutput('WARN', scopeStr, message, meta);
      },
      error(message: string, error?: any) {
        logOutput('ERROR', scopeStr, message, error);
      },
      debug(message: string, meta?: any) {
        logOutput('DEBUG', scopeStr, message, meta);
      },
      child(...subSegments: string[]) {
        return logger.scoped(...segments, ...subSegments);
      },
    };
  },

  info(arg1: string, arg2?: any, arg3?: any): void {
    if (arg2 !== undefined && typeof arg2 === 'string') {
      logOutput('INFO', arg1, arg2, arg3);
    } else {
      logOutput('INFO', '', arg1, arg2);
    }
  },

  warn(arg1: string, arg2?: any, arg3?: any): void {
    if (arg2 !== undefined && typeof arg2 === 'string') {
      logOutput('WARN', arg1, arg2, arg3);
    } else {
      logOutput('WARN', '', arg1, arg2);
    }
  },

  error(arg1: string, arg2?: any, arg3?: any): void {
    if (arg2 !== undefined && typeof arg2 === 'string') {
      logOutput('ERROR', arg1, arg2, arg3);
    } else {
      logOutput('ERROR', '', arg1, arg2);
    }
  },

  debug(arg1: string, arg2?: any, arg3?: any): void {
    if (arg2 !== undefined && typeof arg2 === 'string') {
      logOutput('DEBUG', arg1, arg2, arg3);
    } else {
      logOutput('DEBUG', '', arg1, arg2);
    }
  },
};
