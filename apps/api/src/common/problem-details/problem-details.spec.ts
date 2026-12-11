import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';
import { toProblemDetails } from './problem-details.js';
import { ValidationProblemException } from './validation-problem.exception.js';

const run = (error: unknown) => toProblemDetails(error, '/test');

const prismaError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('boom', {
    code,
    clientVersion: '7.10.1',
    meta,
  });

const bodyParserError = (status: number, expose = true) =>
  Object.assign(new SyntaxError('Unexpected end of JSON input'), {
    status,
    statusCode: status,
    expose,
  });

describe('toProblemDetails', () => {
  it.each([
    ['string body', new HttpException('Nope', 403), 403, 'Forbidden', 'Nope'],
    [
      'array message is joined',
      new BadRequestException(['a failed', 'b failed']),
      400,
      'Bad Request',
      'a failed; b failed',
    ],
    [
      'object body message',
      new ConflictException('Taken'),
      409,
      'Conflict',
      'Taken',
    ],
  ])('maps HttpException: %s', (_label, error, status, title, detail) => {
    expect(run(error)).toMatchObject({
      type: 'about:blank',
      status,
      title,
      detail,
      instance: '/test',
    });
  });

  it('uses the status phrase as title, never the class name', () => {
    expect(run(new BadRequestException()).title).toBe('Bad Request');
  });

  it('keeps the official errorCode', () => {
    const error = new BadRequestException('weak', {
      errorCode: 'WEAK_PASSWORD',
    });
    expect(run(error).errorCode).toBe('WEAK_PASSWORD');
  });

  it('maps validation issues to JSON pointers', () => {
    const problem = run(
      new ValidationProblemException([
        { message: 'Invalid email', path: ['email'] },
        { message: 'Too small', path: [{ key: 'password' }] },
        { message: 'Bad key', path: ['a/b', '~x'] },
        { message: 'Root problem' },
      ]),
    );

    expect(problem.status).toBe(400);
    expect(problem.errorCode).toBe('VALIDATION_FAILED');
    expect(problem.errors).toEqual([
      { pointer: '/email', detail: 'Invalid email' },
      { pointer: '/password', detail: 'Too small' },
      { pointer: '/a~1b/~0x', detail: 'Bad key' },
      { pointer: '', detail: 'Root problem' },
    ]);
  });

  it('turns a body-parser 4xx error into that status, not 500', () => {
    expect(run(bodyParserError(400))).toMatchObject({
      status: 400,
      title: 'Bad Request',
    });
    expect(run(bodyParserError(413)).status).toBe(413);
  });

  it('reports the conflicting column for P2002', () => {
    expect(run(prismaError('P2002', { target: ['email'] }))).toMatchObject({
      status: 409,
      errorCode: 'DUPLICATE',
      detail: 'Already exists: email',
    });
  });

  it('survives P2002 without meta', () => {
    expect(run(prismaError('P2002')).status).toBe(409);
  });

  it('maps P2025 to 404', () => {
    expect(run(prismaError('P2025'))).toMatchObject({
      status: 404,
      errorCode: 'NOT_FOUND',
    });
  });

  it('treats any other Prisma code as a server error', () => {
    expect(run(prismaError('P9999')).status).toBe(500);
  });

  it('never exposes the message of an unexpected error', () => {
    const problem = run(new Error('secret internal detail'));

    expect(problem.status).toBe(500);
    expect(problem.title).toBe('Internal Server Error');
    expect(JSON.stringify(problem)).not.toContain('secret');
  });

  it('handles non-Error throwables', () => {
    expect(run('a string').status).toBe(500);
    expect(run(undefined).status).toBe(500);
  });

  it('keeps the status of an http-errors style 5xx but hides its message', () => {
    const hidden = Object.assign(new Error('db password is hunter2'), {
      status: 503,
      expose: false,
    });
    const problem = run(hidden);

    expect(problem).toMatchObject({
      status: 503,
      title: 'Service Unavailable',
    });
    expect(JSON.stringify(problem)).not.toContain('hunter2');
  });

  it('never shows the message of a 5xx even when expose is true', () => {
    expect(run(bodyParserError(502)).detail).toBeUndefined();
  });

  it('ignores an error that has a status but no expose flag (not http-errors)', () => {
    const upstream = Object.assign(new Error('upstream said no'), {
      status: 502,
    });
    expect(run(upstream).status).toBe(500);
  });
});
