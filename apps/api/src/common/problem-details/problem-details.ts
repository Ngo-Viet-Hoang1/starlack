import { HttpException } from '@nestjs/common';
import { STATUS_CODES } from 'node:http';
import { Prisma } from '../../generated/prisma/client.js';
import {
  ProblemIssue,
  ValidationProblemException,
} from './validation-problem.exception.js';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export interface ProblemDetails {
  type: 'about:blank';
  title: string;
  status: number;
  detail?: string;
  instance: string;
  errorCode?: string;
  errors?: ProblemIssue[];
}

type Extras = Partial<Pick<ProblemDetails, 'detail' | 'errorCode' | 'errors'>>;

function problem(
  status: number,
  instance: string,
  extras: Extras = {},
): ProblemDetails {
  return {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    instance,
    ...extras,
  };
}

function messageOf(error: HttpException): string | undefined {
  const body = error.getResponse();
  const raw =
    typeof body === 'string' ? body : (body as { message?: unknown }).message;

  if (Array.isArray(raw)) {
    return (
      raw
        .filter((item): item is string => typeof item === 'string')
        .join('; ') || undefined
    );
  }

  return typeof raw === 'string' ? raw : undefined;
}

interface HttpErrorLike {
  status: number;
  expose: boolean;
}

function asHttpError(error: unknown): HttpErrorLike | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const { status, statusCode, expose } = error as {
    status?: unknown;
    statusCode?: unknown;
    expose?: unknown;
  };
  const code = statusCode ?? status;

  if (
    typeof expose !== 'boolean' ||
    typeof code !== 'number' ||
    !Number.isInteger(code) ||
    code < 400 ||
    code > 599
  ) {
    return undefined;
  }

  return { status: code, expose };
}

export function toProblemDetails(
  error: unknown,
  instance: string,
): ProblemDetails {
  if (error instanceof ValidationProblemException) {
    return problem(400, instance, {
      detail: 'Request validation failed',
      errorCode: 'VALIDATION_FAILED',
      errors: error.issues,
    });
  }

  if (error instanceof HttpException) {
    return problem(error.getStatus(), instance, {
      detail: messageOf(error),
      errorCode: error.errorCode,
    });
  }

  const httpError = asHttpError(error);
  if (httpError) {
    const visible = httpError.expose && httpError.status < 500;
    return problem(httpError.status, instance, {
      detail: visible ? (error as Error).message : undefined,
    });
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      const target = Array.isArray(error.meta?.target)
        ? (error.meta.target as string[]).join(', ')
        : undefined;
      return problem(409, instance, {
        errorCode: 'DUPLICATE',
        detail: target ? `Already exists: ${target}` : undefined,
      });
    }
    if (error.code === 'P2025') {
      return problem(404, instance, { errorCode: 'NOT_FOUND' });
    }
  }

  return problem(500, instance);
}
