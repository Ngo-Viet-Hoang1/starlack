import { BadRequestException } from '@nestjs/common';

export interface SchemaIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
  readonly code?: string;
  readonly keys?: readonly string[];
}

export interface ProblemIssue {
  pointer: string;
  detail: string;
  code?: string;
}

function toPointer(
  path: SchemaIssue['path'],
  extra: readonly PropertyKey[] = [],
): string {
  const keys = (path ?? []).map((segment) =>
    typeof segment === 'object' ? segment.key : segment,
  );

  return [...keys, ...extra]
    .map((key) => `/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`)
    .join('');
}

function toProblemIssues(issue: SchemaIssue): ProblemIssue[] {
  const code = issue.code ? { code: issue.code } : {};

  if (issue.code === 'unrecognized_keys' && issue.keys?.length) {
    return issue.keys.map((key) => ({
      pointer: toPointer(issue.path, [key]),
      detail: `Unrecognized key: "${key}"`,
      ...code,
    }));
  }

  return [{ pointer: toPointer(issue.path), detail: issue.message, ...code }];
}

export class ValidationProblemException extends BadRequestException {
  readonly issues: ProblemIssue[];

  constructor(issues: readonly SchemaIssue[]) {
    super('Request validation failed', { errorCode: 'VALIDATION_FAILED' });
    this.issues = issues.flatMap(toProblemIssues);
  }
}
