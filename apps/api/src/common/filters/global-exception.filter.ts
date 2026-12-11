import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  PROBLEM_CONTENT_TYPE,
  toProblemDetails,
} from '../problem-details/problem-details.js';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      this.logger.error(
        'Exception outside the HTTP context',
        exception instanceof Error ? exception.stack : String(exception),
      );
      return;
    }

    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const problem = toProblemDetails(exception, request.path);
    this.log(exception, problem.status, request, problem.errorCode);

    if (response.headersSent) return;
    response.setHeader(
      'Content-Type',
      `${PROBLEM_CONTENT_TYPE}; charset=utf-8`,
    );
    response.status(problem.status).json(problem);
  }

  private log(
    exception: unknown,
    status: number,
    request: Request,
    errorCode?: string,
  ): void {
    const line = `${request.method} ${request.path} -> ${status}${errorCode ? ` ${errorCode}` : ''}`;

    if (status >= 500) {
      this.logger.error(
        line,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else {
      this.logger.debug(line);
    }
  }
}
