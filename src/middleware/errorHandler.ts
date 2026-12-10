import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/errors';
import { logger } from '../utils/logger';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    return next(err);
  }

  const log = logger.scoped('errorHandler', `${req.method} ${req.originalUrl}`);
  const actor = (req as any).user?.email || (req as any).apiClient?.clientId || req.ip || 'anonymous';

  if (err instanceof AppError) {
    log.warn(`Request failed with ${err.statusCode} (${err.code})`, {
      actor,
      code: err.code,
      message: err.message,
      details: err.details || null,
    });

    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        details: err.details || null,
      },
    });
    return;
  }

  // Handle Multer upload errors
  if (err.name === 'MulterError') {
    const isSizeLimit = err.code === 'LIMIT_FILE_SIZE';
    const message = isSizeLimit
      ? `File exceeds maximum allowed upload size limit (${process.env.MAX_UPLOAD_SIZE_MB || 25}MB)`
      : err.message;
    log.warn(`Multer file upload error: ${message}`, { actor, code: err.code });
    res.status(400).json({
      success: false,
      error: {
        code: isSizeLimit ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR',
        message,
        details: isSizeLimit ? { maxSizeBytes: (Number(process.env.MAX_UPLOAD_SIZE_MB) || 25) * 1024 * 1024 } : null,
      },
    });
    return;
  }

  // Handle Mongoose CastError / ValidationError
  if (err.name === 'ValidationError') {
    log.warn(`Mongoose schema validation error`, { actor, errors: err.errors });
    res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: err.message,
        details: err.errors,
      },
    });
    return;
  }

  log.error('Unhandled internal server error', {
    actor,
    message: err.message,
    name: err.name,
    stack: err.stack,
    details: err.details || null,
    $metadata: err.$metadata || null,
    $fault: err.$fault || null,
  });

  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred.',
    },
  });
}
