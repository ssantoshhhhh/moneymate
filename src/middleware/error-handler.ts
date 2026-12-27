import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, NotFoundError } from '../shared/errors/app-error.js';
import type { Logger } from '../shared/utils/logger.js';

export interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: unknown;
  };
}

/** 404 for any route that was not matched. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new NotFoundError(`Route ${req.method} ${req.path} not found`));
};

/**
 * Final error handler. Maps known errors to HTTP responses and hides internals
 * for anything unexpected. Never echoes request bodies.
 */
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const requestId = typeof req.id === 'string' ? req.id : undefined;
    let status = 500;
    let body: ErrorResponseBody;

    if (err instanceof AppError) {
      status = err.statusCode;
      body = {
        error: {
          code: err.code,
          message: err.expose ? err.message : 'Internal server error',
          ...(requestId && { requestId }),
          ...(err.expose && 'details' in err && err.details !== undefined && { details: err.details }),
        },
      };
    } else if (err instanceof ZodError) {
      status = 400;
      body = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          ...(requestId && { requestId }),
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      };
    } else if (isBodyParserError(err)) {
      status = err.status;
      body = {
        error: {
          code: err.type === 'entity.too.large' ? 'PAYLOAD_TOO_LARGE' : 'MALFORMED_REQUEST',
          message: err.type === 'entity.too.large' ? 'Request body too large' : 'Malformed request body',
          ...(requestId && { requestId }),
        },
      };
    } else {
      body = {
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error', ...(requestId && { requestId }) },
      };
    }

    const logPayload = { err, requestId, method: req.method, path: req.path, status };
    if (status >= 500) logger.error(logPayload, 'request failed');
    else logger.warn({ ...logPayload, err: undefined, code: body.error.code }, 'request rejected');

    res.status(status).json(body);
  };
}

interface BodyParserError {
  status: number;
  type: string;
}

function isBodyParserError(err: unknown): err is BodyParserError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    'status' in err &&
    typeof (err as BodyParserError).status === 'number' &&
    typeof (err as BodyParserError).type === 'string' &&
    (err as BodyParserError).type.startsWith('entity.')
  );
}
