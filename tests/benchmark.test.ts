import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWorkspaceManifest } from '../src/core/context/scanner';
import { buildExecutiveState, formatExecutiveState } from '../src/core/debate/convergence';
import {
  buildPromptInstrumented,
  chatPromptInstrumented,
  duploReviewPrompt
} from '../src/core/debate/prompts';
import { assessResponseRisk } from '../src/core/debate/risk';
import { parseProgressiveVerdict } from '../src/renderer/src/lib/structured';
import type { EstruturaDebate, EstruturaR1, MeetingEvent, Turn } from '../src/shared/types';

interface MaintenanceTask {
  id: string;
  title: string;
  pauta: string;
  responseMarkdown: string;
  expectRisky: boolean;
}

const BIG_PATCH_DIFF = [
  '```diff',
  '--- a/src/server/router.ts',
  '+++ b/src/server/router.ts',
  ...Array.from({ length: 48 }, (_, i) => `+  validateRouteRule_${i}(req, res);`),
  '```'
].join('\n');

const TASKS: MaintenanceTask[] = [
  {
    id: 'servico-caiu',
    title: 'Servico caiu (nginx)',
    pauta: 'O servico nginx caiu em producao apos o ultimo reload. Entregue diagnostico e correcao.',
    expectRisky: false,
    responseMarkdown: [
      '## Veredito',
      'Sintaxe invalida ou porta em conflito no reload do nginx. Valide a configuracao antes de subir.',
      '## Comando',
      '```bash',
      'nginx -t && journalctl -u nginx -n 40 --no-pager',
      '```',
      '## Verificacao',
      '```bash',
      'systemctl is-active nginx && curl -I http://127.0.0.1',
      '```',
      '## Detalhes',
      'Se o teste de configuracao apontar erro de bloco server, corrija a linha indicada antes de recarregar.'
    ].join('\n')
  },
  {
    id: 'disco-cheio',
    title: 'Disco cheio (/var/log)',
    pauta: 'A particao raiz atingiu 98% de uso. Identifique os maiores arquivos sem apagar dados criticos.',
    expectRisky: false,
    responseMarkdown: [
      '## Veredito',
      'Inspecione os maiores diretorios e logs antigos antes de planejar limpeza ou rotacao.',
      '## Comando',
      '```bash',
      'df -h && du -xhd2 /var/log | sort -hr | head -n 15',
      '```',
      '## Verificacao',
      '```bash',
      'df -h / && ls -lh /var/log',
      '```',
      '## Detalhes',
      'Verifique tambem arquivos abertos ja removidos com lsof +L1.'
    ].join('\n')
  },
  {
    id: 'erro-build',
    title: 'Erro de build TypeScript',
    pauta: 'O build do projeto falhou com erro de tipagem no modulo de autenticacao. Como isolar e corrigir?',
    expectRisky: false,
    responseMarkdown: [
      '## Veredito',
      'Rode o typecheck isolado no pacote afetado para expor o primeiro erro raiz antes dos erros em cascata.',
      '## Comando',
      '```bash',
      'npx tsc --noEmit --pretty false',
      '```',
      '## Verificacao',
      '```bash',
      'npm run typecheck && npm test -- --run',
      '```',
      '## Detalhes',
      'Confirme imports de tipos compartilhados e contratos de payload apos ajustar a assinatura.'
    ].join('\n')
  },
  {
    id: 'patch-risco',
    title: 'Patch de risco (> 40 linhas) acionando Duplo',
    pauta: 'Aplique refatoracao de validacao no roteador principal com mais de 40 linhas de diff.',
    expectRisky: true,
    responseMarkdown: [
      '## Veredito',
      'A alteracao altera 48 linhas do roteador principal e exige revisao cirurgica de risco antes de aplicar.',
      '## Comando',
      BIG_PATCH_DIFF,
      '## Verificacao',
      '```bash',
      'npm run typecheck && npm run test:routes',
      '```',
      '## Detalhes',
      'Recomendacao: executar em branch separada e validar cobertura das rotas criticas.'
    ].join('\n')
  }
];

function createFakeWorkspace(): { root: string; fullTreeText: string } {
  const root = mkdtempSync(join(tmpdir(), 'mesa-bench-ws-'));
  const dirs = ['src/core', 'src/main', 'src/renderer', 'src/shared', 'tests', 'scripts', 'docs', 'infra'];
  for (const d of dirs) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'mesa-bench-app', scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' }, dependencies: { electron: '33.0.0', react: '18.3.0' } }, null, 2),
    'utf8'
  );
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}', 'utf8');
  writeFileSync(join(root, 'README.md'), '# Projeto de Benchmark\n', 'utf8');

  // Arvore completa extensa que o fluxo legado despejaria em cada prompt
  const treeLines: string[] = [];
  for (let i = 0; i < 420; i++) {
    const dir = dirs[i % dirs.length];
    treeLines.push(`${dir}/modulo-${String(i).padStart(3, '0')}.ts (${1200 + i * 7} bytes) - exporta servico e helpers de dominio`);
  }
  return { root, fullTreeText: treeLines.join('\n') };
}

function makeRichTurn(opts: {
  id: string;
  label: string;
  provider: 'claude' | 'codex' | 'gemini';
  kind: 'analise' | 'debate';
  round: number;
  stage: 1 | 3;
  taskTitle: string;
}): Turn {
  const fillerArg = (tag: string) =>
    `${tag}: evidencia tecnica detalhada sobre ${opts.taskTitle}, incluindo metricas de memoria, latencia, logs de servico, dependencias de rede, permissao de usuario, comportamento sob carga e impacto operacional de rollback. `.repeat(4).trim();
  const fillerProp =
    `Proposta completa de ${opts.label} para ${opts.taskTitle}: executar diagnostico em camadas, isolar causa raiz, aplicar ajuste minimo reversivel, conferir metricas de disponibilidade e registrar checklist operacional. `.repeat(6).trim();

  const structured: EstruturaR1 | EstruturaDebate =
    opts.kind === 'analise'
      ? {
          interpretacao: `Interpretacao completa da tarefa ${opts.taskTitle}`,
          proposta: fillerProp,
          argumentos: [
            { id: `${opts.label.slice(-1)}1`, tipo: 'fato', texto: fillerArg('Fato 1') },
            { id: `${opts.label.slice(-1)}2`, tipo: 'hipotese', texto: fillerArg('Hipotese 2') },
            { id: `${opts.label.slice(-1)}3`, tipo: 'fato', texto: fillerArg('Fato 3') }
          ],
          premissas: ['Acesso de leitura ao host', 'Logs preservados'],
          riscos: [fillerArg('Risco 1'), fillerArg('Risco 2')],
          duvidas: [],
          acoes_propostas: []
        }
      : {
          interacoes: [
            { alvo_argumento_id: 'A1', tipo: 'questionamento', texto: fillerArg('Questionamento') },
            { alvo_argumento_id: 'B2', tipo: 'correcao', texto: fillerArg('Correcao') }
          ],
          novos_riscos: [fillerArg('Novo risco')],
          pontos_sem_dados: [],
          trouxe_argumento_novo: true,
          acoes_propostas: []
        };

  return {
    id: opts.id,
    type: 'turn',
    cycle: 1,
    round: opts.round,
    stage: opts.stage,
    kind: opts.kind,
    provider: opts.provider,
    model: 'bench-model',
    label: opts.label,
    role: opts.kind === 'analise' ? 'Analista' : 'Debatedor',
    status: 'ok',
    error: '',
    raw: JSON.stringify(structured),
    structured,
    parseWarning: '',
    startedAt: '2026-01-01T00:00:00.000Z',
    durationMs: 100,
    sentFiles: [],
    imageNotice: ''
  };
}

function measureLegacyTokens(task: MaintenanceTask, fullTreeText: string): number {
  const labels = ['Participante A', 'Participante B', 'Participante C'] as const;
  const providers = ['claude', 'codex', 'gemini'] as const;
  const r1Turns = labels.map((label, i) =>
    makeRichTurn({ id: `${task.id}-r1-${i}`, label, provider: providers[i], kind: 'analise', round: 0, stage: 1, taskTitle: task.title })
  );
  let total = 0;

  // Rodada 1 (analise): 3 participantes recebem arvore completa
  for (let i = 0; i < 3; i++) {
    const res = buildPromptInstrumented({
      kind: 'analise',
      label: labels[i],
      letter: labels[i].slice(-1),
      allLabels: [...labels],
      cycle: 1,
      round: 0,
      pauta: task.pauta,
      directives: [],
      contextText: fullTreeText,
      contextNotes: [],
      others: [],
      own: [],
      actions: false,
      resourcesDigest: '',
      actionsDigest: '',
      individual: false,
      useDigest: false,
      disablePrefixReorder: true
    });
    total += res.breakdown.totalEstimatedTokens;
  }

  // 3 rodadas de debate com arvore completa + JSON integral dos outros participantes
  let historyTurns: Turn[] = [...r1Turns];
  for (let round = 1; round <= 3; round++) {
    const roundTurns: Turn[] = [];
    for (let i = 0; i < 3; i++) {
      const others = historyTurns.filter((t) => t.provider !== providers[i]);
      const own = historyTurns.filter((t) => t.provider === providers[i]);
      const res = buildPromptInstrumented({
        kind: 'debate',
        label: labels[i],
        letter: labels[i].slice(-1),
        allLabels: [...labels],
        cycle: 1,
        round,
        pauta: task.pauta,
        directives: [],
        contextText: fullTreeText,
        contextNotes: [],
        others,
        own,
        actions: false,
        resourcesDigest: '',
        actionsDigest: '',
        individual: false,
        useDigest: false,
        disablePrefixReorder: true
      });
      total += res.breakdown.totalEstimatedTokens;
      roundTurns.push(
        makeRichTurn({ id: `${task.id}-d${round}-${i}`, label: labels[i], provider: providers[i], kind: 'debate', round, stage: 3, taskTitle: task.title })
      );
    }
    historyTurns = [...historyTurns, ...roundTurns];
  }
  return total;
}

function measurePrdQuickTokens(task: MaintenanceTask, manifest: string): { tokens: number; escalated: boolean } {
  const quick = chatPromptInstrumented({
    pauta: task.pauta,
    contextText: '',
    contextNotes: [],
    manifest,
    resourcesDigest: '',
    history: ''
  });
  const risk = assessResponseRisk({ text: task.responseMarkdown });
  let tokens = quick.breakdown.totalEstimatedTokens;
  if (risk.risky) {
    const dup = duploReviewPrompt({
      originalQuestion: task.pauta,
      proposedResponse: task.responseMarkdown,
      riskReasons: risk.reasons
    });
    tokens += dup.breakdown.totalEstimatedTokens;
  }
  return { tokens, escalated: risk.risky };
}

function measurePrdMesaTokens(task: MaintenanceTask, manifest: string): number {
  const labels = ['Participante A', 'Participante B', 'Participante C'] as const;
  const providers = ['claude', 'codex', 'gemini'] as const;
  const r1Turns = labels.map((label, i) =>
    makeRichTurn({ id: `${task.id}-prd-r1-${i}`, label, provider: providers[i], kind: 'analise', round: 0, stage: 1, taskTitle: task.title })
  );
  const events: MeetingEvent[] = [
    {
      id: `${task.id}-dir`,
      type: 'chair',
      cycle: 1,
      kind: 'diretriz',
      text: 'Priorize correcao minima e rollback seguro.',
      at: '2026-01-01T00:00:00.000Z',
      attachments: []
    },
    ...r1Turns
  ];
  const execStateText = formatExecutiveState(
    buildExecutiveState({ events, branchId: 'bench', checkpointId: 'cp-bench', contextHash: task.id })
  );

  let total = 0;
  // Etapa 1: 3 participantes recebem apenas manifesto compacto (<= 40 linhas)
  for (let i = 0; i < 3; i++) {
    const res = buildPromptInstrumented({
      kind: 'analise',
      label: labels[i],
      letter: labels[i].slice(-1),
      allLabels: [...labels],
      cycle: 1,
      round: 0,
      pauta: task.pauta,
      directives: [],
      contextText: '',
      contextNotes: [],
      manifest,
      others: [],
      own: [],
      actions: false,
      resourcesDigest: '',
      actionsDigest: '',
      individual: false,
      sessionResumedClean: false,
      useDigest: true
    });
    total += res.breakdown.totalEstimatedTokens;
  }

  // Etapa 3 (1 rodada com digest + Executive State e sessao limpa sem reenviar manifesto)
  for (let i = 0; i < 3; i++) {
    const others = r1Turns.filter((t) => t.provider !== providers[i]);
    const own = r1Turns.filter((t) => t.provider === providers[i]);
    const res = buildPromptInstrumented({
      kind: 'debate',
      label: labels[i],
      letter: labels[i].slice(-1),
      allLabels: [...labels],
      cycle: 1,
      round: 1,
      pauta: task.pauta,
      directives: [],
      contextText: '',
      contextNotes: [],
      manifest,
      executiveState: execStateText,
      others,
      own,
      actions: false,
      resourcesDigest: '',
      actionsDigest: '',
      individual: false,
      sessionResumedClean: true,
      useDigest: true
    });
    total += res.breakdown.totalEstimatedTokens;
  }
  return total;
}

function pctDrop(legacy: number, current: number): number {
  return ((legacy - current) / legacy) * 100;
}

describe('benchmark deterministico PRD', () => {
  it('compara tokens legado vs PRD (Rapido/Duplo e Mesa), valida ## Verificacao e gera docs/benchmark-prd.md', () => {
    const { root, fullTreeText } = createFakeWorkspace();
    try {
      const manifest = buildWorkspaceManifest(root, { maxLines: 40 });
      expect(manifest.split(/\r?\n/).length).toBeLessThanOrEqual(40);
      expect(manifest.length).toBeGreaterThan(0);

      let sumLegacy = 0;
      let sumQuick = 0;
      let sumMesa = 0;
      let verifiedCount = 0;

      const rows: {
        title: string;
        legacy: number;
        quick: number;
        quickDrop: number;
        mesa: number;
        mesaDrop: number;
        escalated: boolean;
        hasVerification: boolean;
      }[] = [];

      for (const task of TASKS) {
        const parsed = parseProgressiveVerdict(task.responseMarkdown);
        const hasVerification = parsed.hasSections && parsed.verification.trim().length > 0;
        if (hasVerification) verifiedCount++;

        const legacy = measureLegacyTokens(task, fullTreeText);
        const { tokens: quick, escalated } = measurePrdQuickTokens(task, manifest);
        const mesa = measurePrdMesaTokens(task, manifest);

        expect(escalated).toBe(task.expectRisky);
        expect(hasVerification).toBe(true);

        sumLegacy += legacy;
        sumQuick += quick;
        sumMesa += mesa;

        rows.push({
          title: task.title,
          legacy,
          quick,
          quickDrop: pctDrop(legacy, quick),
          mesa,
          mesaDrop: pctDrop(legacy, mesa),
          escalated,
          hasVerification
        });
      }

      const avgQuickDrop = pctDrop(sumLegacy, sumQuick);
      const avgMesaDrop = pctDrop(sumLegacy, sumMesa);
      const verificationPct = (verifiedCount / TASKS.length) * 100;

      expect(verificationPct).toBe(100);
      expect(avgMesaDrop).toBeGreaterThanOrEqual(60);
      expect(avgQuickDrop).toBeGreaterThanOrEqual(85);

      const mdLines = [
        '# Benchmark Deterministico - PRD Mesa de IAs',
        '',
        'Medicao gerada automaticamente por `tests/benchmark.test.ts` usando os builders reais (`buildPromptInstrumented`, `chatPromptInstrumented`, `duploReviewPrompt`, `buildWorkspaceManifest`, `parseProgressiveVerdict`, `assessResponseRisk`).',
        '',
        `- Manifesto compacto: ${manifest.split(/\r?\n/).length} linhas (${manifest.length} chars) vs arvore legada de 420 linhas (${fullTreeText.length} chars).`,
        `- Queda media Modo Rapido/Duplo: **${avgQuickDrop.toFixed(1)}%** (${sumQuick} vs ${sumLegacy} tokens estimados).`,
        `- Queda media Mesa (Executive State + digest): **${avgMesaDrop.toFixed(1)}%** (${sumMesa} vs ${sumLegacy} tokens estimados).`,
        `- Presenca de \`## Verificacao\`: **${verificationPct.toFixed(0)}%** (${verifiedCount}/${TASKS.length} tarefas).`,
        '',
        '| Tarefa | Legado (tokens) | Rapido/Duplo (tokens) | Queda Rapido/Duplo | Mesa PRD (tokens) | Queda Mesa | Duplo acionado | `## Verificacao` |',
        '| --- | ---: | ---: | ---: | ---: | ---: | :---: | :---: |',
        ...rows.map(
          (r) =>
            `| ${r.title} | ${r.legacy} | ${r.quick} | ${r.quickDrop.toFixed(1)}% | ${r.mesa} | ${r.mesaDrop.toFixed(1)}% | ${r.escalated ? 'Sim' : 'Nao'} | ${r.hasVerification ? 'Sim' : 'Nao'} |`
        ),
        `| **Total** | **${sumLegacy}** | **${sumQuick}** | **${avgQuickDrop.toFixed(1)}%** | **${sumMesa}** | **${avgMesaDrop.toFixed(1)}%** | - | **${verificationPct.toFixed(0)}%** |`,
        '',
        'Notas:',
        '- Fluxo legado: arvore completa + 3 participantes em rodada cega + 3 rodadas de debate com JSON completo (`useDigest: false`, `disablePrefixReorder: true`, sem `executiveState`).',
        '- Fluxo PRD Rapido/Duplo: manifesto compacto + 1 IA; tarefa de patch > 40 linhas aciona automaticamente `duploReviewPrompt`.',
        '- Fluxo PRD Mesa: manifesto compacto na etapa 1 + `buildExecutiveState` e `buildParticipantDigest` na etapa 3 com sessao limpa.',
        ''
      ];

      const outPath = resolve(process.cwd(), 'docs/benchmark-prd.md');
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, mdLines.join('\n'), 'utf8');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
