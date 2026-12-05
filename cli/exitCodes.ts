export const CLI_VERSION = '0.5.0';

export const EXIT_OK = 0;
export const EXIT_AUDIT_FAIL = 1;
export const EXIT_USAGE_ERROR = 2;
export const EXIT_RUNTIME_ERROR = 3;
export const EXIT_INTERRUPTED = 130;

export type FailOnLevel = 'fail' | 'warn' | 'never';
export type AuditVerdictStatus = 'pass' | 'warn' | 'fail';

export class CliUsageError extends Error {
  readonly exitCode = EXIT_USAGE_ERROR;

  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export class CliRuntimeError extends Error {
  readonly exitCode = EXIT_RUNTIME_ERROR;

  constructor(message: string) {
    super(message);
    this.name = 'CliRuntimeError';
  }
}

export interface GateEvaluationResult {
  status: AuditVerdictStatus;
  exitCode: number;
}

/**
 * Avalia o veredito determinístico e o exit code (0 ou 1) para CI/scripts
 * com base em falhas/alertas e na política `--fail-on`.
 */
export function evaluateGate(params: {
  hasFail: boolean;
  hasWarn: boolean;
  failOn: FailOnLevel;
}): GateEvaluationResult {
  const status: AuditVerdictStatus = params.hasFail
    ? 'fail'
    : params.hasWarn
      ? 'warn'
      : 'pass';

  if (params.failOn === 'never') {
    return { status, exitCode: EXIT_OK };
  }
  if (params.failOn === 'warn') {
    return {
      status,
      exitCode: params.hasFail || params.hasWarn ? EXIT_AUDIT_FAIL : EXIT_OK,
    };
  }
  return {
    status,
    exitCode: params.hasFail ? EXIT_AUDIT_FAIL : EXIT_OK,
  };
}
