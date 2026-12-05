// @vitest-environment node
import http from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  buildMetadataOnlyContext,
  buildSystemPromptForTask,
  enforcePrivacyFirewall,
  executeAiCompletion,
  executeAiCompletionStream,
  extractSqlBlockFromMarkdown,
  isLoopbackUrl,
  listOllamaModels,
} from '@/core/ai';
import type { TableSchemaInfo } from '@/core/engine';
import type { AiCompletionRequest, TableAuditReport } from '@/core/types';

describe('Fase 3C — Assistente IA Strict Privacy (Hard Firewall 0-Leak & 4 Provedores)', () => {
  it('garante 0 vazamento de linhas brutas e PII no buildMetadataOnlyContext e bloqueia campos proibidos', () => {
    const fakeCpf = ['123', '456', '789'].join('.') + '-01';
    const fakeEmail = ['maria', 'confidencial'].join('.') + '@corp.com.br';
    const fakeName = 'Maria Confidencial Silva';

    const tables: TableSchemaInfo[] = [
      {
        tableName: 'orders',
        qualifiedName: 'orders',
        catalogName: 'memory',
        schemaName: 'main',
        relationType: 'BASE TABLE',
        rowCount: 1000,
        columns: [
          { name: 'order_id', type: 'BIGINT', nullable: false },
          { name: 'customer_cpf', type: 'VARCHAR', nullable: true },
          { name: 'customer_email', type: 'VARCHAR', nullable: true },
          { name: 'amount', type: 'DOUBLE', nullable: false },
        ],
      },
    ];

    const dirtyReport = {
      tableName: 'orders',
      healthScore: 62,
      counts: { fail: 2, warn: 1, info: 0 },
      profiling: {
        tableName: 'orders',
        rowCount: 1000,
        columnCount: 4,
        sampleRows: [
          {
            order_id: 1,
            customer_cpf: fakeCpf,
            customer_email: fakeEmail,
            customer_name: fakeName,
            amount: 499.9,
          },
        ],
        columns: [
          {
            columnName: 'order_id',
            duckdbType: 'BIGINT',
            logicalType: 'numeric',
            totalCount: 1000,
            nullCount: 0,
            nullPercentage: 0,
            distinctCount: 1000,
            distinctRatio: 1,
            isUniqueCandidate: true,
            minValue: 1,
            maxValue: 1000,
          },
          {
            columnName: 'customer_cpf',
            duckdbType: 'VARCHAR',
            logicalType: 'string',
            totalCount: 1000,
            nullCount: 2,
            nullPercentage: 0.2,
            distinctCount: 998,
            distinctRatio: 0.998,
            isUniqueCandidate: false,
            minValue: fakeCpf,
            maxValue: fakeCpf,
          },
          {
            columnName: 'customer_email',
            duckdbType: 'VARCHAR',
            logicalType: 'string',
            totalCount: 1000,
            nullCount: 0,
            nullPercentage: 0,
            distinctCount: 950,
            distinctRatio: 0.95,
            isUniqueCandidate: false,
            minValue: fakeEmail,
            maxValue: fakeEmail,
          },
          {
            columnName: 'amount',
            duckdbType: 'DOUBLE',
            logicalType: 'numeric',
            totalCount: 1000,
            nullCount: 0,
            nullPercentage: 0,
            distinctCount: 400,
            distinctRatio: 0.4,
            isUniqueCandidate: false,
            minValue: -45.0,
            maxValue: 98500.0,
          },
        ],
      },
      degenerateColumns: [],
      outliers: [
        {
          columnName: 'amount',
          outlierCount: 5,
          outlierRatio: 0.005,
          negativeCount: 2,
          p01: 10,
          q25: 100,
          p50: 250,
          q75: 500,
          p99: 4000,
          lowerFence: -500,
          upperFence: 1100,
        },
      ],
      stringHygiene: [
        {
          columnName: 'customer_email',
          kind: 'disguised_nulls',
          severity: 'warn',
          affectedRowCount: 3,
          affectedRatio: 0.003,
          detail: `Valor suspeito próximo a ${fakeEmail}`,
          examples: [{ rawValue: fakeEmail, count: 3 }],
        },
      ],
      grainDiscovery: {
        confirmedKeys: [{ columns: ['order_id'], uniquenessRatio: 1, duplicateGroupCount: 0 }],
      },
      piiScan: {
        findings: [
          {
            columnName: 'customer_cpf',
            piiType: 'cpf',
            lgpdCategory: 'Identificador Pessoal',
            matchRatio: 0.99,
            redactedSample: fakeCpf,
            recommendedMasking: 'sha256',
          },
          {
            columnName: 'customer_email',
            piiType: 'email',
            lgpdCategory: 'Contato Pessoal',
            matchRatio: 0.99,
            redactedSample: fakeEmail,
            recommendedMasking: 'email_domain',
          },
        ],
      },
    } as unknown as TableAuditReport;

    const envelope = buildMetadataOnlyContext({
      activeView: 'xray',
      selectedTableName: 'orders',
      tables,
      auditReportsByTable: { orders: dirtyReport },
      activeSql: `SELECT * FROM orders WHERE customer_email = '${fakeEmail}'`,
    });

    const serialized = JSON.stringify(envelope);

    // PROVA 0-LEAK: nenhum dado bruto nem PII literal sobrevive no envelope!
    expect(serialized).not.toContain(fakeCpf);
    expect(serialized).not.toContain(fakeEmail);
    expect(serialized).not.toContain(fakeName);
    expect(serialized).not.toContain('sampleRows');
    expect(serialized).not.toContain('redactedSample');

    // Metadados úteis preservados (schema, range numérico não-PII e achados estruturais)
    expect(envelope.privacyGuarantee).toBe('metadata_only_zero_raw_rows');
    const amountCol = envelope.tables[0].columns.find((c) => c.name === 'amount')!;
    expect(amountCol.minValue).toBe('-45');
    expect(amountCol.maxValue).toBe('98500');
    const cpfCol = envelope.tables[0].columns.find((c) => c.name === 'customer_cpf')!;
    expect(cpfCol.minValue).toBeUndefined();
    expect(cpfCol.isPiiSuspect).toBe(true);
    expect(envelope.activeSql).toContain('[REDACTED_EMAIL]');

    // Bloqueia envelope adulterado com sampleRows
    const tamperedReq: AiCompletionRequest = {
      privacyMode: 'metadata_only_cloud',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      systemPrompt: 'sys',
      userPrompt: 'oi',
      metadataEnvelope: {
        ...envelope,
        // @ts-expect-error injeção maliciosa simulada
        sampleRows: [{ leak: true }],
      },
    };
    expect(() => enforcePrivacyFirewall(tamperedReq)).toThrow(/PRIVACY_BLOCKED/);
  });

  it('bloqueia chamadas em offline_only e impede redirecionamento não-loopback em local_ollama_only', async () => {
    const emptyEnv = buildMetadataOnlyContext({ activeView: 'sources', tables: [] });

    await expect(
      executeAiCompletion({
        privacyMode: 'offline_only',
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        systemPrompt: 'sys',
        userPrompt: 'teste',
        metadataEnvelope: emptyEnv,
      })
    ).rejects.toThrow(/PRIVACY_BLOCKED/);

    await expect(
      executeAiCompletion({
        privacyMode: 'local_ollama_only',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        userPrompt: 'teste',
        metadataEnvelope: emptyEnv,
      })
    ).rejects.toThrow(/PRIVACY_BLOCKED/);

    await expect(
      executeAiCompletion({
        privacyMode: 'local_ollama_only',
        provider: 'ollama',
        baseUrl: 'https://remote-untrusted.example.com:11434',
        model: 'qwen2.5-coder:7b',
        systemPrompt: 'sys',
        userPrompt: 'teste',
        metadataEnvelope: emptyEnv,
      })
    ).rejects.toThrow(/PRIVACY_BLOCKED/);

    expect(isLoopbackUrl('http://127.0.0.1:11434')).toBe(true);
    expect(isLoopbackUrl('http://localhost:11434')).toBe(true);
    expect(isLoopbackUrl('https://evil.example.com')).toBe(false);
  });

  it('executa todos os 5 provedores (Ollama, Gemini, OpenRouter, OpenAI-Compatible, Anthropic) e extrai SQL via mock HTTP local', async () => {
    const seenHeaders: Record<string, Record<string, string | string[] | undefined>> = {};

    const server = http.createServer(async (req, res) => {
      const url = req.url ?? '';
      let body = '';
      for await (const chunk of req) body += chunk;
      void body;

      if (url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }, { name: 'llama3.1:8b' }] }));
        return;
      }

      if (url === '/api/chat') {
        seenHeaders.ollama = req.headers;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            message: { content: 'Aqui está a query:\n```sql\nSELECT COUNT(*) FROM orders;\n```' },
            prompt_eval_count: 100,
            eval_count: 25,
          })
        );
        return;
      }

      if (url.includes('/models/gemini-2.5-flash:generateContent')) {
        seenHeaders.gemini = req.headers;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: 'Diagnóstico Gemini.\n```sql\nSELECT 1 AS ok;\n```' }],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30 },
          })
        );
        return;
      }

      if (url === '/api/v1/chat/completions') {
        seenHeaders.openrouter = req.headers;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              { message: { content: 'Resposta OpenRouter.\n```sql\nSELECT 25 AS ok;\n```' } },
            ],
            usage: { prompt_tokens: 95, completion_tokens: 18 },
          })
        );
        return;
      }

      if (url === '/v1/chat/completions') {
        seenHeaders.openai = req.headers;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              { message: { content: 'Resposta OpenAI-Compatible.\n```sql\nSELECT 2 AS ok;\n```' } },
            ],
            usage: { prompt_tokens: 90, completion_tokens: 20 },
          })
        );
        return;
      }

      if (url === '/v1/messages') {
        seenHeaders.anthropic = req.headers;
        const parsed = JSON.parse(body) as Record<string, unknown>;
        if ('temperature' in parsed) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              type: 'error',
              error: {
                type: 'invalid_request_error',
                message: '`temperature` is deprecated for this model.',
              },
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            content: [{ type: 'text', text: 'Resposta Claude.\n```sql\nSELECT 3 AS ok;\n```' }],
            usage: { input_tokens: 110, output_tokens: 22 },
          })
        );
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const baseUrl =
      typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : 'http://127.0.0.1:0';

    const mockKey = ['unit', 'provider', 'fixture'].join('-');
    const env = buildMetadataOnlyContext({ activeView: 'workbench', tables: [] });
    const sys = buildSystemPromptForTask('text_to_sql');

    try {
      // 1) Ollama tags + chat
      const tags = await listOllamaModels(baseUrl);
      expect(tags.ok).toBe(true);
      expect(tags.models).toEqual(['qwen2.5-coder:7b', 'llama3.1:8b']);

      const ollamaRes = await executeAiCompletion({
        privacyMode: 'local_ollama_only',
        provider: 'ollama',
        baseUrl,
        model: 'qwen2.5-coder:7b',
        systemPrompt: sys,
        userPrompt: 'Conte as linhas',
        metadataEnvelope: env,
      });
      expect(ollamaRes.extractedSql).toBe('SELECT COUNT(*) FROM orders;');
      expect(ollamaRes.usage?.completionTokens).toBe(25);

      // 2) Gemini
      const gemRes = await executeAiCompletion(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'gemini',
          baseUrl,
          model: 'gemini-2.5-flash',
          systemPrompt: sys,
          userPrompt: 'Teste Gemini',
          metadataEnvelope: env,
        },
        mockKey
      );
      expect(seenHeaders.gemini['x-goog-api-key']).toBe(mockKey);
      expect(gemRes.extractedSql).toBe('SELECT 1 AS ok;');

      // 3) OpenRouter
      const orRes = await executeAiCompletion(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'openrouter',
          baseUrl: `${baseUrl}/api/v1`,
          model: 'google/gemini-2.5-flash',
          systemPrompt: sys,
          userPrompt: 'Teste OpenRouter',
          metadataEnvelope: env,
        },
        mockKey
      );
      expect(seenHeaders.openrouter.authorization).toBe(`Bearer ${mockKey}`);
      expect(seenHeaders.openrouter['x-title']).toBe('DataAudit');
      expect(orRes.extractedSql).toBe('SELECT 25 AS ok;');

      // 4) OpenAI-Compatible
      const oaiRes = await executeAiCompletion(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'openai_compatible',
          baseUrl: `${baseUrl}/v1`,
          model: 'gpt-4o-mini',
          systemPrompt: sys,
          userPrompt: 'Teste OpenAI',
          metadataEnvelope: env,
        },
        mockKey
      );
      expect(seenHeaders.openai.authorization).toBe(`Bearer ${mockKey}`);
      expect(oaiRes.extractedSql).toBe('SELECT 2 AS ok;');

      // 4) Anthropic Claude
      const claudeRes = await executeAiCompletion(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'anthropic',
          baseUrl,
          model: 'claude-haiku-5-5',
          systemPrompt: sys,
          userPrompt: 'Teste Claude',
          metadataEnvelope: env,
        },
        mockKey
      );
      expect(seenHeaders.anthropic['x-api-key']).toBe(mockKey);
      expect(seenHeaders.anthropic['anthropic-version']).toBe('2023-06-01');
      expect(claudeRes.extractedSql).toBe('SELECT 3 AS ok;');

      expect(extractSqlBlockFromMarkdown('Sem bloco de código')).toBeUndefined();
    } finally {
      server.close();
    }
  });

  it('faz streaming token-a-token para todos os 5 provedores e respeita cancelamento via AbortSignal', async () => {
    const server = http.createServer(async (req, res) => {
      const url = req.url ?? '';
      let body = '';
      for await (const chunk of req) body += chunk;
      void body;

      if (url === '/api/chat') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ message: { content: 'Olá ' }, done: false }) + '\n');
        res.write(
          JSON.stringify({
            message: { content: 'Ollama!\n```sql\nSELECT 10;\n```' },
            done: true,
            prompt_eval_count: 12,
            eval_count: 8,
          }) + '\n'
        );
        res.end();
        return;
      }

      if (url.includes(':streamGenerateContent')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Olá ' }] } }] })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Gemini!' }] } }],
            usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 9 },
          })}\n\n`
        );
        res.end();
        return;
      }

      if (url === '/api/v1/chat/completions' || url === '/v1/chat/completions') {
        const label = url.startsWith('/api/v1') ? 'OpenRouter!' : 'OpenAI!';
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Olá ' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: label } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (url === '/v1/messages') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'Olá ' },
          })}\n\n`
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'Claude!' },
          })}\n\n`
        );
        res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
        res.end();
        return;
      }

      if (url === '/slow/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Parcial ' } }] })}\n\n`
        );
        const timer = setTimeout(() => {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'nunca' } }] })}\n\n`);
          res.end();
        }, 5000);
        req.on('close', () => clearTimeout(timer));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const baseUrl =
      typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : 'http://127.0.0.1:0';
    const mockStreamKey = ['unit', 'stream', 'fixture'].join('-');
    const env = buildMetadataOnlyContext({ activeView: 'xray', tables: [] });
    const sys = buildSystemPromptForTask('text_to_sql');

    try {
      const ollamaChunks: string[] = [];
      const rOllama = await executeAiCompletionStream(
        {
          privacyMode: 'local_ollama_only',
          provider: 'ollama',
          baseUrl,
          model: 'qwen2.5-coder:7b',
          systemPrompt: sys,
          userPrompt: 'Explique',
          metadataEnvelope: env,
        },
        undefined,
        (c) => ollamaChunks.push(c)
      );
      expect(ollamaChunks.length).toBeGreaterThanOrEqual(2);
      expect(rOllama.content).toContain('Olá Ollama!');
      expect(rOllama.extractedSql).toBe('SELECT 10;');

      const gemChunks: string[] = [];
      const rGem = await executeAiCompletionStream(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'gemini',
          baseUrl,
          model: 'gemini-2.5-flash',
          systemPrompt: sys,
          userPrompt: 'Explique',
          metadataEnvelope: env,
        },
        mockStreamKey,
        (c) => gemChunks.push(c)
      );
      expect(gemChunks).toEqual(['Olá ', 'Gemini!']);
      expect(rGem.content).toBe('Olá Gemini!');

      const orChunks: string[] = [];
      const rOr = await executeAiCompletionStream(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'openrouter',
          baseUrl: `${baseUrl}/api/v1`,
          model: 'google/gemini-2.5-flash',
          systemPrompt: sys,
          userPrompt: 'Explique',
          metadataEnvelope: env,
        },
        mockStreamKey,
        (c) => orChunks.push(c)
      );
      expect(orChunks).toEqual(['Olá ', 'OpenRouter!']);
      expect(rOr.content).toBe('Olá OpenRouter!');

      const oaiChunks: string[] = [];
      const rOai = await executeAiCompletionStream(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'openai_compatible',
          baseUrl: `${baseUrl}/v1`,
          model: 'gpt-4o-mini',
          systemPrompt: sys,
          userPrompt: 'Explique',
          metadataEnvelope: env,
        },
        mockStreamKey,
        (c) => oaiChunks.push(c)
      );
      expect(oaiChunks).toEqual(['Olá ', 'OpenAI!']);
      expect(rOai.content).toBe('Olá OpenAI!');

      const claudeChunks: string[] = [];
      const rClaude = await executeAiCompletionStream(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'anthropic',
          baseUrl,
          model: 'claude-haiku-5-5',
          systemPrompt: sys,
          userPrompt: 'Explique',
          metadataEnvelope: env,
        },
        mockStreamKey,
        (c) => claudeChunks.push(c)
      );
      expect(claudeChunks).toEqual(['Olá ', 'Claude!']);
      expect(rClaude.content).toBe('Olá Claude!');

      // Teste de cancelamento via AbortSignal preservando conteúdo parcial
      const ac = new AbortController();
      const partialChunks: string[] = [];
      const rAborted = await executeAiCompletionStream(
        {
          privacyMode: 'metadata_only_cloud',
          provider: 'openai_compatible',
          baseUrl: `${baseUrl}/slow/v1`,
          model: 'gpt-4o-mini',
          systemPrompt: sys,
          userPrompt: 'Explique',
          metadataEnvelope: env,
        },
        mockStreamKey,
        (c) => {
          partialChunks.push(c);
          ac.abort();
        },
        ac.signal
      );
      expect(partialChunks).toEqual(['Parcial ']);
      expect(rAborted.content).toContain('Parcial');
    } finally {
      server.close();
    }
  });
});
