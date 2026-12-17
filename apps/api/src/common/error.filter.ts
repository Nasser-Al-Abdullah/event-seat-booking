import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { AppError } from './errors';

/**
 * Catches everything thrown in a request and answers in our one error format.
 * Unknown errors become a 500 without leaking internals; they are logged instead.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const err = this.toAppError(exception);
    for (const [name, value] of Object.entries(err.headers)) res.setHeader(name, value);
    res.status(err.status).json(err.toBody());
  }

  private toAppError(e: unknown): AppError {
    if (e instanceof AppError) return e;

    // Malformed JSON body: Express's body parser throws before our code runs.
    const parserError = e as { type?: string; status?: number };
    if (parserError?.type === 'entity.parse.failed') {
      return new AppError(400, 'INVALID_REQUEST', 'Request body is not valid JSON');
    }

    if (e instanceof HttpException) {
      const status = e.getStatus();
      if (status === 404) return new AppError(404, 'NOT_FOUND', 'No such endpoint');
      if (status < 500) return new AppError(status, 'INVALID_REQUEST', e.message);
    }

    this.logger.error(e instanceof Error ? e.stack ?? e.message : String(e));
    return new AppError(500, 'INTERNAL_ERROR', 'Something went wrong');
  }
}
