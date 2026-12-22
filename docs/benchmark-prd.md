# Benchmark Deterministico - PRD Mesa de IAs

Medicao gerada automaticamente por `tests/benchmark.test.ts` usando os builders reais (`buildPromptInstrumented`, `chatPromptInstrumented`, `duploReviewPrompt`, `buildWorkspaceManifest`, `parseProgressiveVerdict`, `assessResponseRisk`).

- Manifesto compacto: 12 linhas (226 chars) vs arvore legada de 420 linhas (31245 chars).
- Queda media Modo Rapido/Duplo: **99.7%** (2128 vs 654045 tokens estimados).
- Queda media Mesa (Executive State + digest): **91.1%** (58050 vs 654045 tokens estimados).
- Presenca de `## Verificacao`: **100%** (4/4 tarefas).

| Tarefa | Legado (tokens) | Rapido/Duplo (tokens) | Queda Rapido/Duplo | Mesa PRD (tokens) | Queda Mesa | Duplo acionado | `## Verificacao` |
| --- | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| Servico caiu (nginx) | 161526 | 358 | 99.8% | 14508 | 91.0% | Nao | Sim |
| Disco cheio (/var/log) | 162075 | 359 | 99.8% | 14520 | 91.0% | Nao | Sim |
| Erro de build TypeScript | 162606 | 360 | 99.8% | 14520 | 91.1% | Nao | Sim |
| Patch de risco (> 40 linhas) acionando Duplo | 167838 | 1051 | 99.4% | 14502 | 91.4% | Sim | Sim |
| **Total** | **654045** | **2128** | **99.7%** | **58050** | **91.1%** | - | **100%** |

Notas:
- Fluxo legado: arvore completa + 3 participantes em rodada cega + 3 rodadas de debate com JSON completo (`useDigest: false`, `disablePrefixReorder: true`, sem `executiveState`).
- Fluxo PRD Rapido/Duplo: manifesto compacto + 1 IA; tarefa de patch > 40 linhas aciona automaticamente `duploReviewPrompt`.
- Fluxo PRD Mesa: manifesto compacto na etapa 1 + `buildExecutiveState` e `buildParticipantDigest` na etapa 3 com sessao limpa.
