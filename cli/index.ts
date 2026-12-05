import { QueryCancelledError, QueryTimeoutError } from '@/core/engine/types';
import {
  getStringListFlag,
  parseCliArgs,
  renderCommandHelp,
  renderGlobalHelp,
} from './cliParser';
import { runCheckCommand } from './commands/check';
import { runDbtCommand } from './commands/dbt';
import { runDiffCommand } from './commands/diff';
import { runLintCommand } from './commands/lint';
import { runScd2Command } from './commands/scd2';
import { runTemporalCommand } from './commands/temporal';
import { runXrayCommand } from './commands/xray';
import {
  CLI_VERSION,
  CliRuntimeError,
  CliUsageError,
  EXIT_INTERRUPTED,
  EXIT_OK,
  EXIT_RUNTIME_ERROR,
  EXIT_USAGE_ERROR,
} from './exitCodes';
import type { NodeDataEngine } from './runtime/nodeDataEngine';

/**
 * Executa a CLI a partir de `argv` (sem `node` e sem o caminho do script) e retorna o exit code.
 */
export async function runCli(argv: string[]): Promise<number> {
  let activeEngine: NodeDataEngine | null = null;
  let interrupted = false;

  const onSignal = () => {
    interrupted = true;
    activeEngine?.cancelActive();
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const invocation = parseCliArgs(argv);

    if (invocation.globalOpts.version) {
      process.stdout.write(`dataaudit v${CLI_VERSION}\n`);
      return EXIT_OK;
    }

    if (invocation.globalOpts.help || !invocation.command) {
      const helpText = invocation.command
        ? renderCommandHelp(invocation.command)
        : renderGlobalHelp();
      process.stdout.write(helpText);
      return EXIT_OK;
    }

    const { command, globalOpts } = invocation;

    // Comandos estáticos não inicializam DuckDB
    if (command === 'dbt') {
      return await runDbtCommand(invocation);
    }

    const lintSources = command === 'lint' ? getStringListFlag(invocation.rawValues, 'source') : [];
    if (command === 'lint' && lintSources.length === 0) {
      return await runLintCommand(invocation);
    }

    // Demais comandos montam motor DuckDB nativo sob demanda (lazy import evita carregar N-API em --help/dbt/lint)
    const { NodeDataEngine: NodeDataEngineCtor } = await import('./runtime/nodeDataEngine');
    activeEngine = new NodeDataEngineCtor({
      limits: {
        defaultTimeoutMs: globalOpts.timeoutMs,
        memoryLimitMb: globalOpts.memoryLimitMb,
        threads: globalOpts.threads,
      },
    });

    switch (command) {
      case 'xray':
        return await runXrayCommand(invocation, activeEngine);
      case 'diff':
        return await runDiffCommand(invocation, activeEngine);
      case 'temporal':
        return await runTemporalCommand(invocation, activeEngine);
      case 'scd2':
        return await runScd2Command(invocation, activeEngine);
      case 'check':
        return await runCheckCommand(invocation, activeEngine);
      case 'lint':
        return await runLintCommand(invocation, activeEngine);
      default:
        throw new CliUsageError(`Comando não suportado: "${String(command)}".`);
    }
  } catch (err) {
    if (interrupted || err instanceof QueryCancelledError) {
      process.stderr.write('Execução interrompida pelo usuário (SIGINT).\n');
      return EXIT_INTERRUPTED;
    }
    if (err instanceof CliUsageError) {
      process.stderr.write(`Erro de uso: ${err.message}\n`);
      return EXIT_USAGE_ERROR;
    }
    if (err instanceof QueryTimeoutError) {
      process.stderr.write(`Timeout do motor DuckDB: ${err.message}\n`);
      return EXIT_RUNTIME_ERROR;
    }
    if (err instanceof CliRuntimeError) {
      process.stderr.write(`Erro de execução: ${err.message}\n`);
      return EXIT_RUNTIME_ERROR;
    }
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Erro inesperado: ${msg}\n`);
    return EXIT_RUNTIME_ERROR;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (activeEngine) {
      await activeEngine.dispose();
    }
  }
}

// Auto-execução quando invocado diretamente pelo bundle CLI (dist-cli/dataaudit.cjs)
if (typeof require !== 'undefined' && require.main === module) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
