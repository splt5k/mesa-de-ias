# Mesa de IA's — Ciclo 2

**Assunto:** Vamos analisar o projeto entender o objetivo proposto dele, já o nosso objetivo aki é: Vamos analisar a ideia do projeto e propor um PRD de melhorias, otimização, redução de uso desnecessário de tokens, visual Clean e objetivo, chat interativo  com possibilidade de STOP BREAK imediato e voltar no tempo caso usuario note que perguntou errado algo do tipo!!!

Vamos transformar esse no melhor Genio da Manutenção, seja em objetividade, qualidade, visual e acima de tudo experiencia e otimização de custo e tempo.
**Desfecho:** Consenso alcançado
**Motivo do encerramento:** Limite de 3 rodada(s) de réplica atingido.
**Rodadas de réplica executadas:** 3
**Participantes:** Participante A · Claude; Participante B · OpenAI / Codex; Participante C · Gemini

## Alertas
- Maioria/unanimidade numérica não prova correção: confira os pontos a verificar.

## Consensos sustentados
- PRD FINAL — GÊNIO DA MANUTENÇÃO (versão de execução)

PRINCÍPIO: cada pergunta deve virar uma ação útil e verificável no menor custo. A Mesa multi-IA é uma escalada, não o padrão. O usuário pode parar, editar e voltar a qualquer momento, sem perder nada.

1) MODOS E ROTEAMENTO (P0, Sprint 1)
- Modo Rápido (padrão): 1 IA. A CLI roda com cwd no workspace e perfil somente leitura em adapters.ts: Claude com allowedTools Read/Grep/Glob, Codex em sandbox read-only, Gemini sem auto-edit.
- Modo Duplo: 1 IA responde e 1 IA barata revisa apenas o comando ou diff proposto (cerca de 1–2k tokens).
- Modo Mesa: fluxo atual (cega → debate → convergência), acionado pelo usuário.
- Escalada por RISCO DA AÇÃO, não pelo texto da pergunta. Qualquer resposta que proponha escrita, comando destrutivo (rm, drop, restart, chmod, kill…) ou patch acima de N linhas passa automaticamente pela revisão Duplo antes do card de confirmação. A sugestão de Mesa aparece no máximo 1 vez por pergunta, com 1 clique e custo estimado visível.
- Fallback de provedor só por disponibilidade ou cota (quota.ts). Não há retry silencioso após erro.
- Toda escrita passa exclusivamente por actions/manager.ts, com preview do diff. Diagnósticos externos (systemctl, logs fora do workspace) saem como comando copiável ou card de ação confirmado.
- Lista de bloqueio única, compartilhada por scanner.ts, pelo perfil somente leitura e por redact.ts: .gitignore, node_modules, .git, binários, arquivos acima do teto de tamanho, .env*, *.pem, id_*, credenciais e data/ do app.

2) ECONOMIA DE TOKENS (P0, Sprints 1 e 3)
- Instrumentação desde a Sprint 1 em prompts.ts: bytes e tokens por bloco (regras, contexto, histórico, respostas dos outros, pergunta) em cada turno. Uso real vindo da CLI quando disponível; caso contrário, rotulado como "estimado".
- Prompt em 4 camadas, nesta ordem: (1) prefixo estático com regras e schema, idêntico byte a byte entre participantes e ciclos, com teste de hash em engine.test.ts; (2) Executive State; (3) delta e digest; (4) identidade do participante, pauta e pergunta atual.
- A árvore completa não vai no prompt. Vai um manifesto curto (no máximo cerca de 40 linhas: stack, pastas-raiz, arquivos-chave) gerado por scanner.ts, e a leitura é feita sob demanda.
- O delta de contexto só é enviado quando a sessão nativa é retomada de forma limpa. Sessão nova recebe manifesto + Executive State.
- O Executive State é DETERMINÍSTICO, montado em convergence.ts sem chamada de LLM: decisões do Presidente copiadas literalmente, propostas aceitas, ids de argumentos com status, riscos e mitigações, e o texto do último ciclo truncado por campo.
- Na Mesa, o digest entre participantes leva argumentos de até 300 caracteres e proposta de até 800, gerado em anonymize.ts.
- Parada antecipada: se a rodada cega convergir 80% ou mais, o fluxo pula o debate.
- A compactação vale só para o histórico da conversa. Evidência técnica (logs, configs, código) nunca é resumida. Botão "Expandir contexto" no máximo 1 vez por pergunta, com custo visível.
- Cache de prefixo é ganho adicional, medido pelo campo de cache da CLI quando ele existe. Se um provedor mostrar acerto zero, o prompt deixa de ser reordenado para ele. O KPI principal é a redução absoluta de tokens de entrada.
- Orçamento (LimitsForm.tsx):
  - checagem antes de cada chamada, com estimativa exibida e bloqueio da etapa que ultrapassaria o limite;
  - botão "Continuar (+N tokens est.)" quando o limite é atingido;
  - no meio do stream, apenas um teto de segurança de 150%;
  - schema e prompt obrigam a ordem Veredito → Comando → Verificação, então mesmo um corte preserva a ação principal;
  - turnos interrompidos contam consumo estimado (prompt + caracteres parciais / 4), sem mostrar custo zero enganoso.

3) STOP BREAK IMEDIATO (P0, Sprint 1)
- Um executionId monotônico e um AbortController por turno, propagados engine → service → runner → ssh.ts/webActions.ts.
- Sequência ao parar: invalidar o executionId primeiro, fechar o stdio, descartar qualquer chunk ou ACK tardio, depois kill.
- Local: runner.ts com windowsHide: true, detached: false e `taskkill /PID <pid> /T /F`.
- SSH:
  - o shell remoto é detectado na conexão;
  - em POSIX: `setsid sh -c 'echo $$; exec timeout <T> <cmd>'`, cancelado com `kill -TERM -<pgid>` e, após 3 s, `-KILL`;
  - em Windows remoto: Ctrl+C no PTY, depois `taskkill /PID /T /F`;
  - timeout no servidor de 120 s por padrão;
  - se o shell não for detectável, o card avisa ANTES da execução que o comando não é cancelável remotamente.
- Nenhum comando SSH de escrita roda sem confirmação explícita.
- Estados: running | stopping | stopped | cancelRequested | remoteUnknown | done | error. A UI nunca afirma "parado" para uma ação remota não confirmada.
- SLA: UI em "parando" em até 300 ms; processo encerrado em até 2 s; zero processos órfãos (verificado em teste).
- Esc e o botão (Enviar vira STOP vermelho) param NA HORA em todos os modos, sem segundo toque. O handler fica em MainApp.tsx e só dispara se não houver modal, drawer, popover ou busca aberta (pilha em lib/overlay.ts).
- Proteção contra STOP acidental: cada turno de participante concluído é um sub-checkpoint persistido. O banner pós-STOP oferece "Retomar" (Enter) por 10 s, reexecutando só os interrompidos.
- A saída parcial fica preservada com o rótulo "interrompido" e não entra no contexto seguinte, salvo inclusão explícita.
- Sessão nativa interrompida é marcada como dirty. A próxima pergunta abre sessão nova (manifesto + Executive State), nunca resume.
- Após o STOP, o foco volta ao Composer com a pergunta pronta para editar.

4) VOLTAR NO TEMPO
Sprint 2a (P0):
- Modelo de dados: Checkpoint{id, parentId, branchId, userMsg, contextHash, providerSessionIds, actionIds, status, schemaVersion} em repo.ts, com escrita atômica via atomic.ts.
- Main process é a fonte única do activeBranchId. Todo evento IPC leva stateVersion monotônico; se houver lacuna, o renderer faz resync.
- Gravações só são aceitas se executionId, branchId e stateVersion baterem.
- Ações de UI: ✎ em cada mensagem e ↑ com o Composer vazio criam um novo ramo. O seletor ‹1/2› traz o rótulo "arquivado no ramo anterior". "Voltar para aqui" reverte só a conversa por padrão.
- Ramo novo nunca dá resume na sessão de ramo abandonado. Executive State e cache são indexados por (branchId, checkpointId, contextHash).
- Migração preguiçosa de reuniões legadas para a branch "main", com .bak antes da primeira escrita.
- Ao abrir o app, uma reconciliação rebaixa turnos em running/stopping para interrupted.
- Ctrl+Z permanece 100% nativo.

Sprint 2b (P1) — rollback de arquivos:
- Workspace git: snapshot via `git stash create`/`write-tree` no checkpoint e restauração seletiva com `git checkout <snap> -- <arquivos>`.
- Fora do git, fallback em manager.ts:
  - pré-imagem deduplicada por SHA-256 + postApplyHash;
  - validação em 2 fases (hash + permissão de escrita, 3 retries contra EPERM/EBUSY);
  - journal + temp/rename com reversão dos arquivos já trocados se algum falhar;
  - em caso de divergência ou bloqueio, diff de 3 vias por arquivo;
  - binários ou arquivos acima de 5 MB guardam só o hash;
  - GC em 30 dias ou 200 MB.
- A opção "Reverter conversa + arquivos" só fica habilitada quando é viável. Ações SSH aparecem como não reversíveis, com o comando inverso sugerido.

5) VISUAL LIMPO (P1, Sprint 4)
- Coluna única de chat.
- TurnCard em 3 blocos: Veredito (Diagnóstico, Comando copiável, Verificação) → Passos/Patch → Bruto/Deliberação/Terminal recolhido.
- Modo Rápido em markdown com cabeçalhos fixos, interpretado em streaming por lib/structured.ts. JSON fica só na Mesa. Nenhuma chamada extra de resumo.
- adapters.ts normaliza os streams num único evento interno (texto, uso, ferramenta, fim). Versões das CLIs fixadas em prepare-portable-clis.mjs. Teste de contrato em providers.real.test.ts. Se o stream falhar, o fallback mostra a fase e o texto completo no fim.
- RightPanel e Drawer ocultos por padrão.
- Participantes como avatares com status.
- Composer: seletor Rápido/Duplo/Mesa e badge de tokens do contexto anexado.
- Rodapé com tokens, custo (real vs estimado) e tempo.
- Tema neutro com 1 acento, semáforo só para status, sem cards aninhados.

6) QUALIDADE "GÊNIO" (P1, Sprint 5)
- Fluxo fixo: Diagnóstico → Hipótese → Correção → Verificação.
- Playbooks (serviço caiu, disco cheio, erro de build).
- Memória curta do workspace (stack, paths, servidores), reutilizada no manifesto.
- Logs passam por redact.ts.

7) ROADMAP
- S1: STOP em cascata + Modo Rápido somente leitura + instrumentação.
- S2a: checkpoints e ramos.
- S3: prompt em 4 camadas, manifesto, delta condicional, Executive State determinístico, digest, Duplo por risco, orçamento.
- S2b: rollback de arquivos.
- S4: visual e streaming.
- S5: playbooks e memória.

8) ACEITE E KPIs
- Testes automatizados:
  - process.test.ts: STOP sem órfãos;
  - engine.test.ts: hash do prefixo estável; sessão nova nunca recebe delta sem base; turno abortado persistido; ramo não reutiliza sessão abandonada;
  - meetings.test.ts: ramificação sem perda e migração;
  - actions.test.ts: rollback 2 fases e bloqueio.
- KPIs medidos em benchmark de 3 a 5 tarefas gravadas (antes vs depois):
  - tokens de entrada por pergunta;
  - custo por pergunta resolvida;
  - % resolvida sem escalar;
  - tempo até a primeira resposta útil (meta de até 5 s no Rápido);
  - presença do comando de verificação correto.
- Metas experimentais: −60% de tokens na Mesa e −85% no Rápido.
  - Sustentado por: Participante A · Claude, Participante B · OpenAI / Codex, Participante C · Gemini
  - Argumentos de apoio: B4, A — Advogado do Diabo: crítica a C3 sobre delta sem base em sessão nova; crítica a B4 sobre o segundo toque no STOP; crítica a B3 sobre separar rewind de conversa do rollback de arquivos., A3, A1, B1, C1, C2

## Consensos parciais
- _nenhum_

## Divergências persistentes
- _nenhum_

## Mudanças de posição
- Participante A · Claude: "Na proposta inicial, eu tinha:
- Ctrl+Z com a caixa vazia restaurando a última pergunta;
- "cerca de 70% resolvido no Rápido" tratado como fato;
- árvore enviada 1 vez por reunião + delta;
- histórico compactado sem definir quem o gera;
- escalada por palavras-chave;
- rollback de arquivos inteiro na Sprint 2;
- corte de orçamento aos 90% no meio do stream;
- confirmação por segundo toque no Esc durante a Mesa (proposta intermediária)." → "PRD FINAL — GÊNIO DA MANUTENÇÃO (versão de execução)

PRINCÍPIO: cada pergunta deve virar uma ação útil e verificável no menor custo. A Mesa multi-IA é uma escalada, não o padrão. O usuário pode parar, editar e voltar a qualquer momento, sem perder nada.

1) MODOS E ROTEAMENTO (P0, Sprint 1)
- Modo Rápido (padrão): 1 IA. A CLI roda com cwd no workspace e perfil somente leitura em adapters.ts: Claude com allowedTools Read/Grep/Glob, Codex em sandbox read-only, Gemini sem auto-edit.
- Modo Duplo: 1 IA responde e 1 IA barata revisa apenas o comando ou diff proposto (cerca de 1–2k tokens).
- Modo Mesa: fluxo atual (cega → debate → convergência), acionado pelo usuário.
- Escalada por RISCO DA AÇÃO, não pelo texto da pergunta. Qualquer resposta que proponha escrita, comando destrutivo (rm, drop, restart, chmod, kill…) ou patch acima de N linhas passa automaticamente pela revisão Duplo antes do card de confirmação. A sugestão de Mesa aparece no máximo 1 vez por pergunta, com 1 clique e custo estimado visível.
- Fallback de provedor só por disponibilidade ou cota (quota.ts). Não há retry silencioso após erro.
- Toda escrita passa exclusivamente por actions/manager.ts, com preview do diff. Diagnósticos externos (systemctl, logs fora do workspace) saem como comando copiável ou card de ação confirmado.
- Lista de bloqueio única, compartilhada por scanner.ts, pelo perfil somente leitura e por redact.ts: .gitignore, node_modules, .git, binários, arquivos acima do teto de tamanho, .env*, *.pem, id_*, credenciais e data/ do app.

2) ECONOMIA DE TOKENS (P0, Sprints 1 e 3)
- Instrumentação desde a Sprint 1 em prompts.ts: bytes e tokens por bloco (regras, contexto, histórico, respostas dos outros, pergunta) em cada turno. Uso real vindo da CLI quando disponível; caso contrário, rotulado como "estimado".
- Prompt em 4 camadas, nesta ordem: (1) prefixo estático com regras e schema, idêntico byte a byte entre participantes e ciclos, com teste de hash em engine.test.ts; (2) Executive State; (3) delta e digest; (4) identidade do participante, pauta e pergunta atual.
- A árvore completa não vai no prompt. Vai um manifesto curto (no máximo cerca de 40 linhas: stack, pastas-raiz, arquivos-chave) gerado por scanner.ts, e a leitura é feita sob demanda.
- O delta de contexto só é enviado quando a sessão nativa é retomada de forma limpa. Sessão nova recebe manifesto + Executive State.
- O Executive State é DETERMINÍSTICO, montado em convergence.ts sem chamada de LLM: decisões do Presidente copiadas literalmente, propostas aceitas, ids de argumentos com status, riscos e mitigações, e o texto do último ciclo truncado por campo.
- Na Mesa, o digest entre participantes leva argumentos de até 300 caracteres e proposta de até 800, gerado em anonymize.ts.
- Parada antecipada: se a rodada cega convergir 80% ou mais, o fluxo pula o debate.
- A compactação vale só para o histórico da conversa. Evidência técnica (logs, configs, código) nunca é resumida. Botão "Expandir contexto" no máximo 1 vez por pergunta, com custo visível.
- Cache de prefixo é ganho adicional, medido pelo campo de cache da CLI quando ele existe. Se um provedor mostrar acerto zero, o prompt deixa de ser reordenado para ele. O KPI principal é a redução absoluta de tokens de entrada.
- Orçamento (LimitsForm.tsx):
  - checagem antes de cada chamada, com estimativa exibida e bloqueio da etapa que ultrapassaria o limite;
  - botão "Continuar (+N tokens est.)" quando o limite é atingido;
  - no meio do stream, apenas um teto de segurança de 150%;
  - schema e prompt obrigam a ordem Veredito → Comando → Verificação, então mesmo um corte preserva a ação principal;
  - turnos interrompidos contam consumo estimado (prompt + caracteres parciais / 4), sem mostrar custo zero enganoso.

3) STOP BREAK IMEDIATO (P0, Sprint 1)
- Um executionId monotônico e um AbortController por turno, propagados engine → service → runner → ssh.ts/webActions.ts.
- Sequência ao parar: invalidar o executionId primeiro, fechar o stdio, descartar qualquer chunk ou ACK tardio, depois kill.
- Local: runner.ts com windowsHide: true, detached: false e `taskkill /PID <pid> /T /F`.
- SSH:
  - o shell remoto é detectado na conexão;
  - em POSIX: `setsid sh -c 'echo $$; exec timeout <T> <cmd>'`, cancelado com `kill -TERM -<pgid>` e, após 3 s, `-KILL`;
  - em Windows remoto: Ctrl+C no PTY, depois `taskkill /PID /T /F`;
  - timeout no servidor de 120 s por padrão;
  - se o shell não for detectável, o card avisa ANTES da execução que o comando não é cancelável remotamente.
- Nenhum comando SSH de escrita roda sem confirmação explícita.
- Estados: running | stopping | stopped | cancelRequested | remoteUnknown | done | error. A UI nunca afirma "parado" para uma ação remota não confirmada.
- SLA: UI em "parando" em até 300 ms; processo encerrado em até 2 s; zero processos órfãos (verificado em teste).
- Esc e o botão (Enviar vira STOP vermelho) param NA HORA em todos os modos, sem segundo toque. O handler fica em MainApp.tsx e só dispara se não houver modal, drawer, popover ou busca aberta (pilha em lib/overlay.ts).
- Proteção contra STOP acidental: cada turno de participante concluído é um sub-checkpoint persistido. O banner pós-STOP oferece "Retomar" (Enter) por 10 s, reexecutando só os interrompidos.
- A saída parcial fica preservada com o rótulo "interrompido" e não entra no contexto seguinte, salvo inclusão explícita.
- Sessão nativa interrompida é marcada como dirty. A próxima pergunta abre sessão nova (manifesto + Executive State), nunca resume.
- Após o STOP, o foco volta ao Composer com a pergunta pronta para editar.

4) VOLTAR NO TEMPO
Sprint 2a (P0):
- Modelo de dados: Checkpoint{id, parentId, branchId, userMsg, contextHash, providerSessionIds, actionIds, status, schemaVersion} em repo.ts, com escrita atômica via atomic.ts.
- Main process é a fonte única do activeBranchId. Todo evento IPC leva stateVersion monotônico; se houver lacuna, o renderer faz resync.
- Gravações só são aceitas se executionId, branchId e stateVersion baterem.
- Ações de UI: ✎ em cada mensagem e ↑ com o Composer vazio criam um novo ramo. O seletor ‹1/2› traz o rótulo "arquivado no ramo anterior". "Voltar para aqui" reverte só a conversa por padrão.
- Ramo novo nunca dá resume na sessão de ramo abandonado. Executive State e cache são indexados por (branchId, checkpointId, contextHash).
- Migração preguiçosa de reuniões legadas para a branch "main", com .bak antes da primeira escrita.
- Ao abrir o app, uma reconciliação rebaixa turnos em running/stopping para interrupted.
- Ctrl+Z permanece 100% nativo.

Sprint 2b (P1) — rollback de arquivos:
- Workspace git: snapshot via `git stash create`/`write-tree` no checkpoint e restauração seletiva com `git checkout <snap> -- <arquivos>`.
- Fora do git, fallback em manager.ts:
  - pré-imagem deduplicada por SHA-256 + postApplyHash;
  - validação em 2 fases (hash + permissão de escrita, 3 retries contra EPERM/EBUSY);
  - journal + temp/rename com reversão dos arquivos já trocados se algum falhar;
  - em caso de divergência ou bloqueio, diff de 3 vias por arquivo;
  - binários ou arquivos acima de 5 MB guardam só o hash;
  - GC em 30 dias ou 200 MB.
- A opção "Reverter conversa + arquivos" só fica habilitada quando é viável. Ações SSH aparecem como não reversíveis, com o comando inverso sugerido.

5) VISUAL LIMPO (P1, Sprint 4)
- Coluna única de chat.
- TurnCard em 3 blocos: Veredito (Diagnóstico, Comando copiável, Verificação) → Passos/Patch → Bruto/Deliberação/Terminal recolhido.
- Modo Rápido em markdown com cabeçalhos fixos, interpretado em streaming por lib/structured.ts. JSON fica só na Mesa. Nenhuma chamada extra de resumo.
- adapters.ts normaliza os streams num único evento interno (texto, uso, ferramenta, fim). Versões das CLIs fixadas em prepare-portable-clis.mjs. Teste de contrato em providers.real.test.ts. Se o stream falhar, o fallback mostra a fase e o texto completo no fim.
- RightPanel e Drawer ocultos por padrão.
- Participantes como avatares com status.
- Composer: seletor Rápido/Duplo/Mesa e badge de tokens do contexto anexado.
- Rodapé com tokens, custo (real vs estimado) e tempo.
- Tema neutro com 1 acento, semáforo só para status, sem cards aninhados.

6) QUALIDADE "GÊNIO" (P1, Sprint 5)
- Fluxo fixo: Diagnóstico → Hipótese → Correção → Verificação.
- Playbooks (serviço caiu, disco cheio, erro de build).
- Memória curta do workspace (stack, paths, servidores), reutilizada no manifesto.
- Logs passam por redact.ts.

7) ROADMAP
- S1: STOP em cascata + Modo Rápido somente leitura + instrumentação.
- S2a: checkpoints e ramos.
- S3: prompt em 4 camadas, manifesto, delta condicional, Executive State determinístico, digest, Duplo por risco, orçamento.
- S2b: rollback de arquivos.
- S4: visual e streaming.
- S5: playbooks e memória.

8) ACEITE E KPIs
- Testes automatizados:
  - process.test.ts: STOP sem órfãos;
  - engine.test.ts: hash do prefixo estável; sessão nova nunca recebe delta sem base; turno abortado persistido; ramo não reutiliza sessão abandonada;
  - meetings.test.ts: ramificação sem perda e migração;
  - actions.test.ts: rollback 2 fases e bloqueio.
- KPIs medidos em benchmark de 3 a 5 tarefas gravadas (antes vs depois):
  - tokens de entrada por pergunta;
  - custo por pergunta resolvida;
  - % resolvida sem escalar;
  - tempo até a primeira resposta útil (meta de até 5 s no Rápido);
  - presença do comando de verificação correto.
- Metas experimentais: −60% de tokens na Mesa e −85% no Rápido." (argumento B4) — As críticas mudaram decisões concretas:
- Ctrl+Z colide com o desfazer nativo (crítica do Advogado do Diabo de C a B4), por isso foi retirado.
- O 70% não tem dados (B), então virou KPI medido.
- Orçamento cortando no meio do stream trunca a resposta, então virou checagem antes de cada chamada.
- Rollback "byte a byte" tem condição de corrida no Windows, então passou a ser em 2 fases. Em repositório git, o git é usado como mecanismo, o que tira da Sprint 2 o risco de construir um "mini-git".

Como Advogado do Diabo, também fechei quatro lacunas:
- Delta sem base em sessão nova: substituído por manifesto + leitura sob demanda.
- Executive State gerado por LLM (custo extra e distorção): passou a ser determinístico.
- Segundo toque no Esc contradiz o "STOP imediato" pedido: substituído por "Retomar".
- Escalada por palavras-chave falha em comandos curtos e perigosos: passou a ser por risco da ação.

O resultado é compatível com os PRDs de B e C em fases, modelo de dados, STOP em cascata, ramos não destrutivos e visual com Veredito primeiro.
- Participante B · OpenAI / Codex: "Eu propunha um resumo de histórico e contexto incremental sem especificar a regra de base de sessão; também sugeria confirmação de segundo toque para STOP em fase avançada da Mesa. Agora o delta fica condicionado a uma sessão retomada válida, e a parada é imediata em todos os modos." → "PRD final — Gênio da Manutenção

Objetivo: entregar diagnósticos e ações de manutenção claros, rápidos e verificáveis, controlando custo e latência e permitindo parar ou corrigir o rumo sem perder o histórico.

1. Fluxo e custo
- Modo Rápido com uma IA é o padrão. Modo Duplo revisa apenas comandos ou diffs de risco; Modo Mesa fica disponível por escolha do usuário ou sugestão explícita, nunca iniciada silenciosamente.
- Fallback automático só por indisponibilidade ou cota. Não repetir automaticamente uma execução que falhou. Limitar a uma sugestão de escalada por pergunta, exibir custo estimado antes e exigir um clique. Ao atingir o orçamento, preservar o parcial e oferecer continuação explícita.
- Instrumentar desde a primeira entrega bytes e tokens por bloco e execução, distinguindo valores informados pelo provedor de estimativas. Metas percentuais de economia e resolução rápida são hipóteses a medir em tarefas de referência, junto com latência e qualidade.
- Usar um manifesto curto do workspace, com stack, pastas e arquivos-chave; não enviar a árvore inteira. As CLIs leem sob demanda com perfil somente leitura, paths autorizados e exclusões para segredos, binários, node_modules e .git. Delta só pode ser enviado quando houver base válida na sessão retomada; sessão nova recebe manifesto e estado executivo, nunca delta isolado.
- O Executive State é determinístico, sem chamada extra de IA: decisões literais do Presidente, propostas aceitas, argumentos com status e riscos/mitigações. Resumir apenas o histórico conversacional; preservar evidência técnica na fonte e carregar trechos relevantes sob demanda. Permitir uma expansão de contexto por pergunta, com custo visível.
- Organizar o prompt com regras estáveis, estado executivo, contexto/digest e pergunta atual. Medir cache real quando o provedor reportar; não contar cache como economia garantida.

2. STOP BREAK
- Botão Enviar vira Parar durante qualquer execução. Esc para a parada somente com execução ativa e sem modal, drawer, popover ou busca aberta. STOP dá feedback visual imediato, invalida primeiro o executionId e descarta qualquer saída tardia.
- Propagar AbortSignal ao motor, provedores, SSH e web. No Windows local, encerrar a árvore CLI com taskkill /T /F e windowsHide; fechar streams e liberar estado. Guardar resultados concluídos por participante como sub-checkpoints para permitir retomada apenas do que foi interrompido.
- Estados distinguem running, stopping, stopped, done, error e cancelamento remoto solicitado/desconhecido. Só declarar parada remota confirmada após ACK; caso contrário, mostrar o estado e um comando de verificação. Comandos remotos persistentes exigem confirmação e timeout.

3. Histórico e voltar no tempo
- Persistir checkpoints imutáveis por mensagem/execução: id, parentId, branchId, userMsg, contextHash, providerSessionIds, actionIds, status e schemaVersion. O processo principal é a fonte de activeBranchId; eventos IPC levam stateVersion monotônico e renderer sincroniza ao detectar lacuna.
- Editar por seta para cima com Composer vazio ou ícone no TurnCard cria uma nova branch, preservando a anterior e oferecendo seletor de retorno. Nunca retomar sessão nativa de branch abandonada; sessão interrompida no meio de ferramenta fica dirty e deve iniciar sessão nova.
- Rewind padrão restaura apenas conversa e contexto. Rollback de arquivos fica para fase posterior: pré-imagem deduplicada por SHA-256 e postApplyHash; validação de todos os arquivos antes da troca, journal e restauração atômica. Divergência ou bloqueio exige diff de três vias e escolha seletiva; não reverter SSH automaticamente.
- Migrar reuniões antigas preguiçosamente para a branch main com schemaVersion e backup antes da primeira escrita. Ao iniciar, reconciliar execuções persistidas como running/stopping para interrupted.

4. Resposta e interface
- Resposta começa com Veredito, Comando/Ação copiável e Verificação. Modo Rápido transmite markdown com cabeçalhos fixos progressivamente; Mesa pode manter schema estruturado. Não usar segunda chamada para resumir.
- Chat em coluna única, Composer fixo, uma cor de destaque e painéis auxiliares recolhidos. TurnCard mostra Veredito; Passos/Patch expansível; Bruto/Deliberação e terminal recolhidos. Exibir modo, branch, status, tempo e custo conhecido/estimado de forma compacta.
- Ctrl+Z permanece nativo. ↑ com Composer vazio edita a última pergunta. STOP é imediato em todos os modos; proteção contra toque acidental vem dos sub-checkpoints e retomada, sem confirmação que atrase a parada.

5. Roadmap executável
- Sprint 1 (P0): STOP em cascata, executionId, estados e descarte tardio; Modo Rápido read-only padrão; instrumentação de payload e consumo real/estimado.
- Sprint 2a (P0): checkpoints, migração, edição, branches, seletor e rewind de conversa.
- Sprint 2b (P1): rollback local seguro com pré-imagens, hash, journal e diff de três vias.
- Sprint 3 (P0): manifesto, Executive State determinístico, delta condicionado a sessão válida, digest e limites de contexto/orçamento.
- Sprint 4 (P1): redesign clean, Veredito progressivo, telemetria refinada e retomada de participantes interrompidos.
- Sprint 5 (P1): playbooks e memória curta do workspace.

Critérios de aceite: feedback de STOP em até 300 ms; processos locais encerrados em até 2 s quando o recurso permitir, sem órfãos; saídas tardias nunca alteram a branch; editar preserva a branch anterior; sessão nova não recebe delta sem base; escrita exige preview e confirmação; rollback não sobrescreve arquivo divergente; economia e qualidade são comparadas em 3–5 tarefas de referência antes de declarar metas atingidas." (argumento A — Advogado do Diabo: crítica a C3 sobre delta sem base em sessão nova; crítica a B4 sobre o segundo toque no STOP; crítica a B3 sobre separar rewind de conversa do rollback de arquivos.) — As críticas finais identificam falhas operacionais concretas: delta sem contexto-base pode produzir diagnóstico incorreto, confirmação de STOP viola a exigência de parada imediata, e implementar rollback complexo junto com branches atrasa a capacidade principal de corrigir perguntas. A solução mantém eficiência com manifesto e leitura sob demanda, limita rollback local a uma fase posterior segura e preserva retomada por sub-checkpoints.
- Participante C · Gemini: "Na v1.0, eu havia colocado Modo Rapido apenas na Fase 3, proposto diff inverso para rollback, mantido Ctrl+Z com caixa vazia para restaurar ultima pergunta, usado confirmacao de 2 toques no Esc em Modo Mesa, exigido hard kill em 500 ms e tratado a reducao de 60% a 75% de tokens como resultado garantido em vez de meta experimental." → "PRD FINAL UNIFICADO - GENIO DA MANUTENCAO v2.0 (PRONTO PARA EXECUCAO)

## 0. Principio de Produto
Uma pergunta de manutencao deve virar uma resposta acionavel no menor custo e tempo possiveis. A Mesa multi-IA e escalada, nao padrao. O usuario tem controle imediato para parar, editar e ramificar qualquer turno sem perder historico nem corromper o workspace.

## 1. Modos de Execucao, Roteamento e Escalada por Risco (P0)
- **Modo Rapido (padrao):** 1 IA com perfil somente leitura no cwd do workspace (`adapters.ts`: Claude com `allowedTools` Read/Grep/Glob, Codex em sandbox read-only, Gemini sem auto-edit). Fallback apenas por disponibilidade/cota em `quota.ts` (sem retry silencioso apos erro).
- **Modo Duplo (revisao cirurgica):** 1 IA barata revisa apenas o comando/diff proposto pela resposta inicial (~1-2k tokens), sem refazer a analise.
- **Modo Mesa (completo):** cega -> debate -> convergencia -> relatorio por 1 IA. Acionado por escolha do usuario ou escalada.
- **Gatilho de escalada por risco da acao:** toda resposta do Rapido que propor escrita local, comando SSH destrutivo (`rm`, `drop`, `restart`, `chmod`, `kill`) ou patch acima do limite configurado dispara revisao automatica no Modo Duplo antes do card de confirmacao. Leitura e diagnostico permanecem com 1 IA. Escalada de conversa (Rapido -> Duplo -> Mesa) limitada a no maximo 1 sugestao por pergunta, sempre com custo estimado visivel e confirmacao em 1 clique.
- **Comandos de diagnostico externos:** separados da whitelist somente leitura local; sao exibidos como comando copiavel ou executados via card de acao com confirmacao em 1 clique em `actions/manager.ts`.

## 2. Economia Real de Tokens e Contexto (P0)
- **Instrumentacao por bloco desde o dia 1 (`prompts.ts`):** registrar bytes e tokens (confirmados pelo provedor ou estimados) separados em: regras, manifesto/arvore, Executive State, delta/digest, pergunta. Usar meta experimental (-60% a -75% em Mesa / ate -85% em Rapido) validada em benchmark interno de 3 a 5 tarefas gravadas em `tests/`; taxa de resolucao em 1 IA e medida como KPI real, sem numero fixo assumido.
- **Manifesto curto em vez de arvore completa (`scanner.ts`):** nao enviar lista integral de arquivos no prompt. Enviar manifesto de ~40 linhas (stack, pastas-raiz, arquivos-chave) e deixar a CLI ler sob demanda com a lista de bloqueio compartilhada (`.gitignore`, `node_modules`, binarios, `.env*`, `*.pem`, `id_*`, credenciais e pasta `data/` do app), alem de teto de tamanho por arquivo e truncamento deterministico.
- **Regra de sessao limpa vs nova:** contexto por delta de hash so e enviado quando a sessao nativa e retomada (`resume` limpo). Em sessao nova ou marcada como `dirty`, enviar sempre manifesto curto + Executive State (coberto por teste em `engine.test.ts`).
- **Executive State deterministico (`convergence.ts`):** montado sem chamada extra de LLM a partir de campos estruturados: decisoes do Presidente (copiadas literalmente, nunca resumidas), propostas aceitas, IDs de argumentos com status (aceito/refutado/aberto) e riscos com mitigacao.
- **Digest entre participantes (`anonymize.ts`):** no debate, cada IA recebe apenas resumo estruturado dos outros (ids, tipo, texto ate 300 chars, proposta ate 800 chars).
- **Prompt em 4 camadas (`prompts.ts`):** (1) prefixo estatico com regras e schema, identico byte a byte entre participantes e ciclos; (2) identidade/pauta/Executive State; (3) delta/digest; (4) pergunta atual. Cache de prefixo e tratado como ganho adicional medido via campo real do provedor (`cache_read_input_tokens` ou equivalente), nunca como economia garantida.
- **Orcamento verificavel (`LimitsForm.tsx`):** checagem entre turnos/ciclos antes de cada chamada, bloqueando a proxima etapa se exceder o limite e exibindo `Continuar (+N tokens est.)` com resposta parcial preservada. No meio do stream ha apenas teto rigido de seguranca de 150% do turno contra loops. Em turnos interrompidos, consumo e marcado como `estimado` (prompt + chars parciais / 4) e somado ao medidor.

## 3. STOP / BREAK Imediato e Retomada Barata (P0)
- **Stop instantaneo em TODOS os modos:** `Esc` (handler unico em `MainApp.tsx` consultando pilha em `lib/overlay.ts`, ativo apenas sem modal/drawer/popover/busca aberto) ou botao vermelho fixo no Composer (substitui Enviar durante execucao) + botao de parar individual no `TurnCard`. Sem confirmacao de segundo toque.
- **Sub-checkpoints e Retomar:** cada participante concluido vira sub-checkpoint persistido. Apos STOP, banner de 10 s oferece `Retomar (Enter)` reexecutando apenas os participantes interrompidos.
- **Cascata tecnica (`engine.ts` -> `service.ts` -> `runner.ts`):** `executionId` monotonico invalidado ANTES do kill; `AbortController` por turno; `detached: false` e `windowsHide: true` no spawn; `taskkill /PID <pid> /T /F` no Windows; fechamento de streams stdio e descarte de qualquer stdout/ACK tardio.
- **SLA em 2 estagios:** UI transiciona para `stopping` em <= 300 ms; encerramento da arvore CLI local em <= 2 s com zero processos orfaos verificados em `tests/process.test.ts`.
- **Estados explicitos:** `running | stopping | cancelRequested | stopped | unknownRemote | interrupted | done | error`.
- **SSH/Web seguro (`ssh.ts`, `webActions.ts`):** nenhum comando de escrita roda sem confirmacao explicita. Detectar shell remoto na conexao: POSIX usa `setsid sh -c 'echo $$; exec timeout <T> <cmd>'` com `kill -TERM -<pgid>` e `-KILL` apos 3 s; Windows remoto captura PID via PowerShell e envia `Ctrl+C` no PTY + `taskkill /PID <pid> /T /F`. Timeout padrao no servidor de 120 s. Se o shell nao for detectado, avisar antes da execucao que nao e cancelavel remotamente. Sem ACK em 5 s, estado vira `unknownRemote` com comando de verificacao sugerido.
- **Sessao nativa e recuperacao de crash:** turno interrompido marca `providerSessionId` como `dirty` (proxima pergunta abre sessao nova com Executive State). Na inicializacao de `meetings/repo.ts`, reconciliar turnos presos em `running`/`stopping` para `interrupted` preservando texto parcial.

## 4. Voltar no Tempo - Checkpoints e Ramificacao (P0/P1)
- **Modelo de dados unico (`shared/types.ts`, `meetings/repo.ts`):** `Checkpoint{id, parentId, branchId, userMsg, contextHash, providerSessionIds, actionIds, status, schemaVersion}`. Main process e fonte unica de `activeBranchId`; todo evento IPC carrega `stateVersion` monotonico com resync completo se o renderer detectar lacuna. Reunioes legadas sofrem migracao preguicosa para branch `main` com backup `.bak` antes da primeira escrita atomica (`atomic.ts`).
- **UX de ramificacao (P0):** icone de edicao em cada mensagem do usuario e `Seta para cima` no Composer vazio criam novo ramo a partir daquele checkpoint (sem apagar o anterior). Rotulo `arquivado no ramo anterior` com seletor `< 1/2 >` no `TurnCard`. `Ctrl+Z` permanece 100% nativo do Electron/Chromium. Nunca dar `resume` em sessao nativa de ramo abandonado.
- **Rollback de arquivos (P1 - git-first + fallback seguro):** o padrao de rewind e `Reverter so a conversa`. Para `Reverter conversa + arquivos`, se o workspace for repo git, usar snapshot nativo (`git stash create`/`write-tree` no checkpoint) e restauracao seletiva (`git checkout <snap> -- <arquivos>`). Fora do git, usar rollback em duas fases em `actions/manager.ts`: pre-imagens deduplicadas por SHA-256 (ignorar binarios/arquivos > 5 MB; GC de 30 dias ou 200 MB) + `postApplyHash`; fase 1 valida hash e permissao de escrita com 3 retries contra `EPERM/EBUSY`; fase 2 grava journal via `atomic.ts` e faz temp+rename. Havendo divergencia ou bloqueio, exibir diff de 3 vias para reversao manual seletiva.

## 5. Visual Clean, Streaming e Qualidade de Manutencao (P1)
- **Layout de foco unico (`MainApp.tsx`, `Room.tsx`):** coluna central unica (>= 72% da largura), `RightPanel` e `Drawer` colapsados por padrao (abrem por icone/atalho). Participantes como avatares compactos com status. Tema escuro neutro, 1 cor de destaque, mono apenas em codigo, sem cards aninhados.
- **TurnCard em 3 blocos:** (1) `Veredito` (Diagnostico -> Comando copiavel -> Verificacao) sempre visivel; (2) `Passos / Patch` expansivel; (3) `Bruto / Deliberacao / Terminal` recolhido. Sem segunda chamada de IA para resumir.
- **Streaming unificado:** Modo Rapido usa Markdown com cabecalhos fixos (`## Veredito`, `## Comando`, `## Verificacao`, `## Detalhes`) parseado progressivamente por `lib/structured.ts`; JSON estruturado fica restrito ao Modo Mesa (lote). `adapters.ts` normaliza eventos de streaming (Claude/Codex/Gemini) em tipo interno unico com fallback para texto completo e versoes fixadas em `prepare-portable-clis.mjs`.
- **Qualidade de manutencao:** fluxo padrao `Diagnostico -> Hipotese -> Correcao -> Verificacao`, playbooks salvos e memoria curta do workspace. Logs e saidas persistidas sempre passam por `redact.ts`.
- **Controles no Composer:** seletor `Rapido | Duplo | Mesa`, badge de tokens estimados do contexto anexado com remocao em 1 clique, botao `Expandir contexto` no TurnCard (limite de 1 expansao/pergunta com custo visivel) e rodape fixo com tokens (real vs estimado), custo e tempo.

## 6. Roadmap de Execucao em 5 Sprints
- **Sprint 1 (P0):** STOP em cascata (`executionId`, `taskkill /T /F`, `AbortSignal` SSH/Web, `Esc` imediato + `Retomar`, reconciliacao no startup) + Modo Rapido somente leitura padrao + instrumentacao de tokens por bloco.
- **Sprint 2a (P0):** `Checkpoint` com `schemaVersion` e migracao `.bak`, `stateVersion` IPC, editar/ramificar com seletor `< 1/2 >`, trava de sessao nativa e rewind apenas da conversa.
- **Sprint 2b (P1):** rollback de arquivos git-first + fallback em 2 fases SHA-256/journal/diff de 3 vias com GC.
- **Sprint 3 (P0):** manifesto ~40 linhas, prompt em 4 camadas, `Executive State` deterministico, digest, escalada automatica por risco (Duplo), orcamento entre turnos + teto de 150%, normalizacao de streaming em `adapters.ts`.
- **Sprint 4 (P1):** redesign clean da `Room` (coluna unica, Veredito progressivo em Markdown, paineis ocultos, telemetria refinada).
- **Sprint 5 (P1):** playbooks de manutencao, memoria curta do workspace e benchmark completo de 3 a 5 tarefas gravadas.

## 7. Criterios de Aceite e Testes (`tests/`)
- `tests/process.test.ts`: UI `stopping` <= 300 ms, CLI encerrada <= 2 s sem processos orfaos, chunks tardios descartados por `executionId`, turno preso reconciliado no boot.
- `tests/engine.test.ts`: sessao nova nunca recebe delta sem manifesto base; prefixo estatico possui hash identico entre participantes; sessao `dirty`/abandonada nunca sofre `resume`; `Retomar` reaproveita sub-checkpoints concluidos.
- `tests/meetings.test.ts`: migracao `.bak` de reuniao legada; edicao cria novo ramo preservando anterior; `stateVersion` fora de ordem dispara resync.
- `tests/actions.test.ts`: rollback git restaura arquivos selecionados; fallback SHA-256 detecta divergencia/`EPERM` e abre diff de 3 vias sem corrupcao parcial.
- `tests/providers.real.test.ts`: flags read-only presentes no Modo Rapido e contrato de normalizacao de streaming validado por provedor.
- Benchmark de referencia (3 a 5 tarefas): comprovar queda de tokens e latencia mantendo presenca do comando de verificacao correto." (argumento A3) — A deliberacao revelou refinamentos tecnicos concretos que eliminam riscos reais no Windows e tornam o plano mais enxuto e seguro: priorizar Modo Rapido e instrumentacao ja na Sprint 1 (maior alavanca de custo), dividir a Sprint 2 em 2a (conversa/ramos) e 2b (rollback git-first com fallback em 2 fases SHA-256), tornar o Executive State deterministico sem chamada extra de LLM, disparar revisao Duplo pelo risco da acao, manter Esc instantaneo com Retomar por sub-checkpoint, usar Markdown progressivo no Modo Rapido para streaming real e separar SLA visual (300 ms) de hard kill local (2 s) e estados remotos SSH (cancelRequested/unknownRemote).

## Riscos levantados
- Kill abrupto de CLI no meio de uma escrita pode corromper arquivos ou a sessão. Mitigação: as ações só são aplicadas após o turno terminar (staging em diff.ts) e toda escrita persistida usa atomic.ts. _(Participante A · Claude)_
- Digest e compactação agressivos podem perder nuances e reduzir a qualidade do debate. Mitigação: benchmark de 3 reuniões de referência comparando a qualidade do veredito antes e depois, mais o botão 'expandir contexto completo' por turno. _(Participante A · Claude)_
- Alguns provedores não cancelam a geração no servidor; mitigar distinguindo cancelamento confirmado de interrupção local e descartando resultados tardios da execução encerrada. _(Participante B · OpenAI / Codex)_
- Resumos e contexto reduzido podem omitir detalhe útil; mitigar mantendo mensagens originais acessíveis e permitindo ampliar o contexto antes de reenviar. _(Participante B · OpenAI / Codex)_
- Rewind dessincronizar historico da conversa com arquivos ja alterados no workspace ou comandos remotos ja executados via SSH. Mitigacao: vincular cada patch aplicado em actions/manager.ts ao cycleId com diff inverso salvo atomicamente, e por padrao oferecer rewind apenas da conversa com aviso claro quando houver efeitos colaterais em disco ou SSH. _(Participante C · Gemini)_
- STOP BREAK deixar processos filhos CLI vivos em segundo plano ou estado travado em running no renderer/main. Mitigacao: encapsular cada spawn em runner.ts com registro de PID e encerramento em arvore (taskkill /T /F /PID) sob AbortController, persistir status aborted atomicamente em finalmente e cobrir com teste automatizado em tests/process.test.ts. _(Participante C · Gemini)_
- Contaminação da sessão do provedor no rewind: se o runner reaproveitar a sessão nativa da CLI (resume/continue), a IA continua 'lembrando' da pergunta errada mesmo depois da edição. Solução: guardar providerSessionIds por checkpoint; ao ramificar, abrir uma sessão nova (ou um fork da sessão daquele checkpoint) e nunca dar resume na sessão da branch abandonada. Cobrir com teste em engine.test.ts. _(Participante A · Claude)_
- A telemetria de custo subestima o STOP: o provedor cobra os tokens gerados até o kill, mas a CLI morta não informa o uso. Solução: marcar o consumo do turno interrompido como 'estimado' (tokens do prompt + caracteres parciais / 4) e somá-lo ao orçamento de LimitsForm, para que o usuário não veja um custo zero enganoso. _(Participante A · Claude)_
- Resumos e deltas podem omitir um detalhe necessário ao diagnóstico. Mitigação: preservar o material original, permitir ampliar o contexto e comparar qualidade e custo em tarefas de referência antes de ativar compactação agressiva por padrão. _(Participante B · OpenAI / Codex)_
- Editar uma mensagem e retomar a conversa pode misturar respostas ou ações de execuções distintas. Mitigação: associar saídas e ações a IDs imutáveis de execução e checkpoint; aceitar resultados somente para a branch ativa. _(Participante B · OpenAI / Codex)_
- Inflação de armazenamento local por excesso de ramificações e pré-imagens de arquivos em sessões longas. Solução: armazenar pré-imagens deduplicadas por hash SHA-256 (content-addressed local via atomic.ts), guardar apenas ponteiros/diffs nos checkpoints de repo.ts e aplicar política de limpeza automática opcional para ramos inativos sem ações aplicadas. _(Participante C · Gemini)_
- Contaminação de contexto entre ramos ou após STOP BREAK (trecho parcial ou fato de um ramo descartado vazar para o Executive State ou cache da nova branch). Solução: indexar Executive State e cache de contexto pela chave (branchId, checkpointId, contextHash) e excluir automaticamente turnos com status stopped/aborted da compactação, salvo inclusão explícita do usuário. _(Participante C · Gemini)_
- Ações externas podem continuar após STOP se o provedor ou recurso não oferecer cancelamento cooperativo; registrar o estado como cancelamento solicitado até confirmação e não alegar parada concluída para operações ainda ativas. _(Participante B · OpenAI / Codex (Advogado do Diabo))_
- A compactação pode ocultar evidência decisiva e o fallback pode aumentar custo; limitar expansão a uma etapa com orçamento explícito e manter a fonte original vinculada ao checkpoint. _(Participante B · OpenAI / Codex (Advogado do Diabo))_
- Quebra do cache de prefixo por conteúdo pessoal no topo: hoje o prompt começa com 'Você é o Participante A', que varia por participante, e com o assunto. Isso invalida o cache entre participantes. Solução: o bloco 1 de prompts.ts contém apenas regras e schema, idênticos byte a byte para todos; a identidade do participante, a pauta e o Executive State vêm depois. Um teste em engine.test.ts compara o hash do prefixo entre participantes e ciclos. _(Participante A · Claude)_
- Modo Rápido com leitura sob demanda pode escrever no workspace se a CLI herdar permissões amplas. Solução: adapters.ts aplica um perfil somente leitura por provedor (Claude com allowedTools Read/Grep/Glob, Codex em sandbox read-only, Gemini em modo de aprovação padrão sem auto-edit). Toda escrita passa exclusivamente por actions/manager.ts com preview do diff; um teste em providers garante que os flags estão presentes no Modo Rápido. _(Participante A · Claude)_
- A escalada automática pode consumir chamadas além do esperado quando uma resposta curta for julgada insuficiente. Mitigação: limitar a uma escalada por pergunta, aplicar orçamento máximo e exigir ação explícita para continuar após o limite. _(Participante B · OpenAI / Codex)_
- Leitura sob demanda pode ampliar o contexto com arquivos irrelevantes ou sensíveis. Mitigação: restringir paths ao workspace autorizado, aplicar exclusões existentes e mostrar os arquivos incluídos antes de ações que alterem o workspace. _(Participante B · OpenAI / Codex)_
- Migracao de reunioes legadas (lista linear) para grafo de checkpoints em meetings/repo.ts pode quebrar leitura de historico antigo ou corromper registros existentes. Solucao: adicionar campo schemaVersion e um migrador preguicoso que converte listas lineares para a branch 'main' com backup .bak antes da primeira escrita atomica via atomic.ts. _(Participante C · Gemini)_
- No Modo Rapido com ferramentas locais (Read/Grep/Glob) sobre o cwd do workspace, buscas amplas podem ler node_modules, .git ou binarios grandes e anular a economia de tokens mesmo com apenas 1 IA. Solucao: aplicar lista de exclusao compartilhada com scanner.ts (.gitignore + pastas pesadas), teto de tamanho por arquivo lido e truncamento deterministico de linhas antes de reinjetar no contexto. _(Participante C · Gemini)_
- Crescimento ilimitado das pre-imagens SHA-256 em disco (`src/core/actions/manager.ts`) ao versionar arquivos grandes ou binarios em dezenas de reunioes, inflando a pasta portatil. Mitigacao: excluir arquivos acima de 5 MB ou binarios do snapshot automatico (registrando apenas o hash e avisando que rollback sera manual) e aplicar garbage collection por retencao (30 dias ou teto de 200 MB) apenas em pre-imagens sem referencia em checkpoints ativos. _(Participante C · Gemini (Advogado do Diabo))_
- Dessincronia da branch ativa entre renderer e `src/core/meetings/repo.ts` em reloads do Electron ou transicoes rapidas entre `stopping` e `rewind`, podendo gravar uma nova pergunta na branch errada. Mitigacao: manter o main process como fonte unica da verdade de `activeBranchId`, enviar `stateVersion` monotonico em todos os eventos IPC e forcar resync completo do renderer ao detectar lacuna de versao. _(Participante C · Gemini (Advogado do Diabo))_
- Um Veredito em JSON não pode ser renderizado em streaming: o JSON só é válido no fim, o que anula o ganho de tempo percebido do Modo Rápido. Solução: o Modo Rápido usa markdown com cabeçalhos fixos (## Veredito / ## Comando / ## Verificação / ## Detalhes), interpretado progressivamente por lib/structured.ts; o schema JSON fica restrito ao Modo Mesa, onde o processamento é por lote. _(Participante A · Claude)_
- Um STOP no meio de uma chamada de ferramenta pode deixar a sessão nativa da CLI inconsistente (tool_use sem tool_result), e o próximo resume falha ou alucina. Solução: todo turno interrompido marca o providerSessionId como 'dirty' no checkpoint; a pergunta seguinte abre uma sessão nova, alimentada com o Executive State do ramo, e nunca dá resume numa sessão suja. Cobrir com teste em engine.test.ts. _(Participante A · Claude)_
- Uma parada ou troca de branch concorrente pode gravar saída na branch errada. Mitigar mantendo activeBranchId e stateVersion no processo principal, validando executionId e versão em cada gravação IPC e sincronizando o renderer ao detectar lacuna. _(Participante B · OpenAI / Codex)_
- O limite de orçamento pode cortar a resposta antes do comando ou da verificação. Mitigar reservando uma parcela final do orçamento para concluir o bloco estruturado e priorizando Veredito, Comando e Verificação antes de explicações adicionais. _(Participante B · OpenAI / Codex)_
- Regras de allowedTools/sandbox read-only no Modo Rapido podem impedir comandos de diagnostico essenciais (ex.: git status, systemctl status, leitura de log fora do workspace), forcando escaladas desnecessarias para a Mesa. Solucao: separar explicitamente leitura local (whitelist somente leitura dentro do workspace autorizado) de comandos de diagnostico externos (gerados como comando copiavel ou executados apenas via card de acao com confirmacao em 1 clique no actions/manager.ts). _(Participante C · Gemini)_
- O stateVersion monotonico entre main e renderer pode ficar defasado durante o encerramento do app ou em crash apos stop-break, deixando um turno persistido com status running ou stopping ao reabrir a reuniao. Solucao: na inicializacao de src/core/meetings/repo.ts, rodar reconciliacao deterministica que rebaixa qualquer turno encontrado em running/stopping para interrupted com aviso discreto e preserva o texto parcial ja gravado atomicamente. _(Participante C · Gemini)_
- Formatos de streaming heterogêneos entre CLIs: stream-json no Claude, eventos JSON no Codex e saída variável no Gemini, além de mudanças de versão das CLIs portáteis. Isso pode quebrar o Veredito progressivo e a telemetria. Mitigação: adapters.ts normaliza tudo num único tipo de evento interno (delta de texto, uso, ferramenta, fim), com versão da CLI fixada em prepare-portable-clis.mjs e teste de contrato por provedor em providers.real.test.ts. Se o stream falhar, cai para a indicação de fase com o texto completo no fim. _(Participante A · Claude (Advogado do Diabo))_
- Rodar CLIs agênticas com ferramentas de leitura no workspace pode levar à leitura de segredos (.env, chaves SSH, tokens), que acabam enviados ao provedor e gravados nos logs da reunião. Mitigação: uma lista de bloqueio compartilhada entre scanner.ts e o perfil somente leitura (.env*, *.pem, id_*, credenciais e a pasta data/ do app), aplicada também por redact.ts sobre a saída persistida. _(Participante A · Claude (Advogado do Diabo))_

## Pontos que exigem verificação externa
- Hipótese (A3): As CLIs (Claude/Codex/Gemini) são processos filhos criados em runner.ts. No Windows, matar só o PID pai deixa netos vivos, então o STOP real exige kill da árvore de processos (taskkill /T). _(Participante A · Claude)_
- Hipótese (B2): O ciclo de múltiplas IAs e o envio repetido de contexto podem contribuir para custo e latência; roteamento e contexto incremental devem ser tratados como prioridades de produto. _(Participante B · OpenAI / Codex)_
- Hipótese (C3): Combinar modo Rapido (1 IA por padrao) + contexto por delta/hash + compactacao de historico em Executive State deve cortar entre 60% e 75% do consumo de tokens em sessoes com 3 ou mais ciclos sem perda de qualidade tecnica. _(Participante C · Gemini)_

## Próximas ações sugeridas
- Verificar: Hipótese (A3): As CLIs (Claude/Codex/Gemini) são processos filhos criados em runner.ts. No Windows, matar só o PID pai deixa netos vivos, então o STOP real exige kill da árvore de processos (taskkill /T).
- Verificar: Hipótese (B2): O ciclo de múltiplas IAs e o envio repetido de contexto podem contribuir para custo e latência; roteamento e contexto incremental devem ser tratados como prioridades de produto.
- Verificar: Hipótese (C3): Combinar modo Rapido (1 IA por padrao) + contexto por delta/hash + compactacao de historico em Executive State deve cortar entre 60% e 75% do consumo de tokens em sessoes com 3 ou mais ciclos sem perda de qualidade tecnica.

## Síntese narrativa
> Síntese narrativa gerada por Claude / opus — confira o quadro auditável.

# PRD — Gênio da Manutenção (versão de execução)

## 0. Visão e princípio

**Objetivo:** transformar a Mesa de IAs em um assistente de manutenção. Cada pergunta deve virar uma ação útil e verificável, no menor custo e no menor tempo.

**Princípios do produto:**
1. **Uma IA é o padrão.** A Mesa multi-IA é uma escalada, nunca o fluxo inicial.
2. **O usuário tem controle total.** Pode parar, editar e voltar a qualquer momento sem perder histórico.
3. **Ação vem antes de explicação.** Toda resposta começa por **Veredito → Comando → Verificação**.
4. **O custo é sempre visível.** Tokens e custo aparecem como "real" ou "estimado". Economia só é declarada depois de medida.

---

## 1. Modos de execução e roteamento (P0 · Sprint 1)

| Modo | Quem participa | Quando entra | Custo típico |
|---|---|---|---|
| **Rápido** (padrão) | 1 IA, somente leitura, `cwd` no workspace | Toda pergunta nova | Mínimo |
| **Duplo** | 1 IA responde e 1 IA barata revisa só o comando ou diff | Automático quando a resposta propõe ação de risco | +1–2k tokens |
| **Mesa** | Fluxo atual: cega → debate → convergência → relator | Escolha do usuário ou sugestão aceita | Alto |

**Regras de roteamento**
- **Perfil somente leitura** no Modo Rápido, definido em `adapters.ts`:
  - Claude: `allowedTools` Read/Grep/Glob.
  - Codex: sandbox read-only.
  - Gemini: sem auto-edit.
- **Escalada por risco da ação, não pelo texto da pergunta.** Passa automaticamente pela revisão Duplo, antes do card de confirmação, qualquer resposta que proponha:
  - escrita local;
  - comando destrutivo (`rm`, `drop`, `restart`, `chmod`, `kill`…);
  - patch acima do limite configurado. **Padrão recomendado: 40 linhas.**
- **Sugestão de Mesa:** no máximo 1 vez por pergunta, com custo estimado visível e confirmação em 1 clique.
- **Fallback de provedor** só por indisponibilidade ou cota (`quota.ts`). Não há retry silencioso depois de erro.
- **Toda escrita** passa exclusivamente por `actions/manager.ts`, com preview do diff.
- **Diagnóstico externo** (`systemctl`, logs fora do workspace, `git status` remoto) sai como comando copiável ou como card de ação confirmado.
- **Lista de bloqueio única**, compartilhada por `scanner.ts`, pelo perfil somente leitura e por `redact.ts`. Bloqueia:
  - `.gitignore`, `node_modules`, `.git`;
  - binários e arquivos acima do teto de tamanho;
  - `.env*`, `*.pem`, `id_*`, credenciais;
  - a pasta `data/` do app.

---

## 2. Economia de tokens (P0 · Sprints 1 e 3)

### 2.1 Instrumentação (Sprint 1)
- `prompts.ts` registra bytes e tokens por bloco em cada turno: regras, manifesto, Executive State, histórico, delta/digest e pergunta.
- O uso real vem da CLI quando ela informa. Quando não informa, o valor aparece rotulado como **"estimado"**.

### 2.2 Prompt em 4 camadas (Sprint 3)

| Camada | Conteúdo | Regra |
|---|---|---|
| 1 | Prefixo estático: regras e schema | Idêntico byte a byte entre participantes e ciclos. Teste de hash em `engine.test.ts` |
| 2 | Executive State | Determinístico, sem chamada de LLM |
| 3 | Delta e digest | Delta só vai quando a sessão nativa é retomada de forma limpa |
| 4 | Identidade do participante, pauta e pergunta atual | Sempre por último |

### 2.3 Contexto enxuto
- **Manifesto em vez de árvore completa.** `scanner.ts` gera no máximo cerca de 40 linhas (stack, pastas-raiz, arquivos-chave). A CLI lê o resto sob demanda.
- **Regra de sessão:**
  - sessão nova ou marcada como *dirty* recebe manifesto + Executive State;
  - delta sem base nunca é enviado.
- **Executive State** é montado em `convergence.ts`, sem chamada de LLM. Contém:
  - decisões do Presidente, copiadas literalmente;
  - propostas aceitas;
  - IDs de argumentos com status (aceito, refutado ou aberto);
  - riscos e mitigações;
  - texto do último ciclo, truncado por campo.
- **Digest da Mesa** (`anonymize.ts`): argumentos com até 300 caracteres e proposta com até 800.
- **Parada antecipada:** se a rodada cega convergir 80% ou mais, o debate é pulado.
- **Compactação vale só para o histórico da conversa.** Logs, configs e código nunca são resumidos.
- **Botão "Expandir contexto":** no máximo 1 vez por pergunta, com custo exibido.
- **Cache de prefixo** conta como ganho adicional:
  - é medido pelo campo da CLI (`cache_read_input_tokens` ou equivalente);
  - se um provedor mostrar acerto zero, o prompt deixa de ser reordenado para ele.

### 2.4 Orçamento (`LimitsForm.tsx`)
- Antes de cada chamada, a estimativa é exibida e a etapa que ultrapassaria o limite é bloqueada.
- Ao atingir o limite, a resposta parcial é preservada e aparece o botão **"Continuar (+N tokens est.)"**.
- No meio do stream existe apenas um teto de segurança de 150% do turno, contra loops.
- O schema obriga a ordem Veredito → Comando → Verificação. Assim, mesmo um corte preserva a ação principal.
- Turno interrompido conta consumo estimado (prompt + caracteres parciais ÷ 4). Nunca aparece custo zero.

---

## 3. STOP BREAK imediato (P0 · Sprint 1)

### 3.1 Interação
- Durante a execução, o botão **Enviar vira STOP vermelho**. Há também um botão de parar individual em cada TurnCard.
- **Esc para na hora, em todos os modos, sem segundo toque.**
  - O handler único fica em `MainApp.tsx`.
  - Ele só dispara se não houver modal, drawer, popover ou busca aberta (pilha em `lib/overlay.ts`).
- **Proteção contra STOP acidental:**
  - cada turno de participante concluído vira um sub-checkpoint persistido;
  - o banner pós-STOP oferece **"Retomar (Enter)"** por 10 s e reexecuta só os participantes interrompidos.
- **Saída parcial** fica preservada com o rótulo "interrompido" e não entra no contexto seguinte, a menos que o usuário a inclua.
- **Foco:** volta ao Composer com a pergunta pronta para editar.

### 3.2 Cascata técnica
1. `executionId` monotônico e um `AbortController` por turno, propagados engine → service → runner → `ssh.ts`/`webActions.ts`.
2. Sequência ao parar:
   - invalidar o `executionId`;
   - fechar o stdio;
   - descartar qualquer chunk ou ACK tardio;
   - fazer o kill.
3. **Local (Windows):**
   - spawn com `windowsHide: true` e `detached: false`;
   - encerramento com `taskkill /PID <pid> /T /F`.
4. **SSH:**
   - o shell remoto é detectado na conexão;
   - **POSIX:** roda com `setsid sh -c 'echo $$; exec timeout <T> <cmd>'` e cancela com `kill -TERM -<pgid>`, seguido de `-KILL` após 3 s;
   - **Windows remoto:** PID capturado via PowerShell, Ctrl+C no PTY e depois `taskkill /PID <pid> /T /F`;
   - timeout padrão no servidor: 120 s;
   - sem ACK em 5 s, o estado vira `unknownRemote`, com comando de verificação sugerido;
   - shell não detectado: o card avisa **antes** da execução que o comando não é cancelável remotamente;
   - nenhum comando SSH de escrita roda sem confirmação explícita.
5. **Sessão nativa** interrompida é marcada como *dirty*. A próxima pergunta abre sessão nova, nunca faz resume.

### 3.3 Estados e SLA
- **Estados:** `running | stopping | cancelRequested | stopped | unknownRemote | interrupted | done | error`.
- A UI nunca afirma "parado" para uma ação remota sem confirmação.
- **SLA:**
  - UI em "parando" em até 300 ms;
  - árvore local encerrada em até 2 s;
  - zero processos órfãos.

---

## 4. Voltar no tempo

### 4.1 Sprint 2a (P0): conversa e ramos
- **Modelo de dados** em `shared/types.ts` e `meetings/repo.ts`, com escrita atômica via `atomic.ts`:
  ```ts
  Checkpoint { id, parentId, branchId, userMsg, contextHash,
               providerSessionIds, actionIds, status, schemaVersion }
  ```
- **Consistência:**
  - o main process é a fonte única do `activeBranchId`;
  - todo evento IPC leva `stateVersion` monotônico, e o renderer faz resync completo se detectar lacuna;
  - uma gravação só é aceita se `executionId`, `branchId` e `stateVersion` baterem.
- **UX:**
  - **✎** em cada mensagem do usuário e **↑** com o Composer vazio criam um novo ramo;
  - o seletor **‹ 1/2 ›** traz o rótulo "arquivado no ramo anterior";
  - "Voltar para aqui" reverte só a conversa por padrão;
  - **Ctrl+Z** continua 100% nativo.
- **Isolamento:**
  - um ramo novo nunca faz resume na sessão de um ramo abandonado;
  - Executive State e cache são indexados por `(branchId, checkpointId, contextHash)`.
- **Migração:** reuniões legadas são convertidas de forma preguiçosa para a branch `main`, com `.bak` antes da primeira escrita.
- **Startup:** uma reconciliação rebaixa turnos em `running`/`stopping` para `interrupted`, preservando o texto parcial.

### 4.2 Sprint 2b (P1): rollback de arquivos
- **Workspace git:**
  - snapshot via `git stash create`/`write-tree` no checkpoint;
  - restauração seletiva com `git checkout <snap> -- <arquivos>`.
- **Fora do git** (`actions/manager.ts`):
  - pré-imagem deduplicada por SHA-256, mais `postApplyHash`;
  - fase 1: validar hash e permissão de escrita, com 3 retries contra `EPERM`/`EBUSY`;
  - fase 2: journal + temp/rename, revertendo os arquivos já trocados se algum falhar;
  - em caso de divergência ou bloqueio, diff de 3 vias por arquivo;
  - binários e arquivos acima de 5 MB guardam só o hash;
  - GC em 30 dias ou 200 MB, apenas em pré-imagens sem referência.
- **"Reverter conversa + arquivos"** só fica habilitado quando é viável.
- **Ações SSH** aparecem como não reversíveis, com o comando inverso sugerido.

---

## 5. Visual limpo e objetivo (P1 · Sprint 4)

**Layout**
- Coluna única de chat, ocupando 72% ou mais da largura.
- `RightPanel` e `Drawer` ficam ocultos por padrão.
- Participantes aparecem como avatares compactos com status.

**TurnCard em 3 blocos**
1. **Veredito**, sempre visível: Diagnóstico, Comando copiável e Verificação.
2. **Passos / Patch**, expansível.
3. **Bruto / Deliberação / Terminal**, recolhido.

**Streaming**
- O Modo Rápido usa markdown com cabeçalhos fixos (`## Veredito`, `## Comando`, `## Verificação`, `## Detalhes`), interpretado progressivamente por `lib/structured.ts`.
- JSON fica só na Mesa.
- Nenhuma chamada extra de resumo.
- `adapters.ts` normaliza todos os streams num evento único (texto, uso, ferramenta, fim).
- Versões das CLIs fixadas em `prepare-portable-clis.mjs`.
- Se o stream falhar, o fallback mostra a fase e o texto completo no fim.

**Composer**
- Seletor **Rápido | Duplo | Mesa**.
- Badge de tokens do contexto anexado, com remoção em 1 clique.

**Rodapé:** tokens, custo (real ou estimado) e tempo.

**Tema:** escuro neutro, 1 cor de destaque, cores de semáforo só para status, fonte mono só em código, sem cards aninhados.

### Atalhos

| Ação | Atalho |
|---|---|
| Parar execução | `Esc` ou botão STOP |
| Retomar após STOP (10 s) | `Enter` |
| Editar última pergunta (novo ramo) | `↑` com o Composer vazio |
| Editar qualquer pergunta | ✎ na mensagem |
| Alternar ramo | ‹ 1/2 › |
| Desfazer texto | `Ctrl+Z` (nativo) |

---

## 6. Qualidade "Gênio" (P1 · Sprint 5)
- **Fluxo fixo de raciocínio:** Diagnóstico → Hipótese → Correção → Verificação.
- **Playbooks:** serviço caiu, disco cheio, erro de build.
- **Memória curta do workspace** (stack, paths, servidores), reaproveitada no manifesto.
- **Redação:** todo log e toda saída persistida passam por `redact.ts`.

---

## 7. Roadmap

| Sprint | Prioridade | Entregas |
|---|---|---|
| **S1** | P0 | STOP em cascata (executionId, taskkill /T, SSH/Web, Esc, Retomar, reconciliação) · Modo Rápido somente leitura como padrão · instrumentação por bloco |
| **S2a** | P0 | Checkpoints, `stateVersion`, ramos, seletor, migração `.bak`, rewind da conversa |
| **S3** | P0 | Prompt em 4 camadas · manifesto · delta condicional · Executive State determinístico · digest · Duplo por risco · orçamento |
| **S2b** | P1 | Rollback git-first e fallback em 2 fases |
| **S4** | P1 | Redesign clean, streaming normalizado, Veredito progressivo |
| **S5** | P1 | Playbooks, memória do workspace, benchmark completo |

---

## 8. Critérios de aceite e KPIs

### 8.1 Testes obrigatórios

| Arquivo | Valida |
|---|---|
| `tests/process.test.ts` | UI em "parando" em até 300 ms · kill em até 2 s · zero órfãos · chunks tardios descartados · reconciliação no boot |
| `tests/engine.test.ts` | Hash do prefixo estável · sessão nova nunca recebe delta sem base · sessão dirty ou abandonada nunca faz resume · Retomar reaproveita sub-checkpoints |
| `tests/meetings.test.ts` | Ramificação sem perda · migração `.bak` · resync quando `stateVersion` chega fora de ordem |
| `tests/actions.test.ts` | Rollback git seletivo · fallback detecta divergência ou `EPERM` sem corrupção parcial |
| `tests/providers.real.test.ts` | Flags somente leitura presentes · contrato de streaming por provedor |

### 8.2 KPIs
Benchmark de 3 a 5 tarefas gravadas, medidas antes e depois.

| KPI | Meta |
|---|---|
| Tokens de entrada por pergunta (Rápido) | −85% (experimental) |
| Tokens de entrada por pergunta (Mesa) | −60% (experimental) |
| Tempo até a primeira resposta útil (Rápido) | ≤ 5 s |
| % de perguntas resolvidas sem escalar | Medido; linha de base na S1 |
| Custo por pergunta resolvida | Queda contínua por sprint |
| Presença do comando de verificação correto | 100% |

### 8.3 Validação das hipóteses do debate
- **Kill da árvore no Windows:** confirmado pelo teste de órfãos em `process.test.ts`.
- **Custo da Mesa causado por contexto repetido:** confirmado pela instrumentação da S1.
- **Redução de 60–75%:** confirmada pelo benchmark antes de qualquer meta virar promessa.

---

## 9. Riscos principais e mitigações

| Risco | Mitigação |
|---|---|
| Kill no meio de uma escrita | Ações aplicadas só depois do turno (staging em `diff.ts`), com escrita via `atomic.ts` |
| Sessão da CLI corrompida após STOP (tool_use sem tool_result) | Sessão marcada como dirty, com sessão nova + Executive State |
| Saída gravada na branch errada | `executionId`, `branchId` e `stateVersion` validados em cada gravação |
| Compactação omite evidência | Evidência técnica nunca é resumida, e o botão "Expandir contexto" fica disponível |
| Leitura de segredos pela CLI | Lista de bloqueio compartilhada com `redact.ts` |
| Somente leitura bloqueia diagnóstico útil | Comando externo copiável ou card de ação confirmado |
| Inflação de disco por pré-imagens | Deduplicação SHA-256, limite de 5 MB e GC de 30 dias ou 200 MB |
| Provedor não cancela no servidor | Estados `cancelRequested`/`unknownRemote` e custo marcado como estimado |
| CLIs mudam o formato de stream | Versões fixadas, teste de contrato e fallback para texto completo |

---

### Cuidados na execução
- Implemente a instrumentação da S1 **antes** de qualquer otimização, para ter uma linha de base real de tokens e latência.
- Rode `process.test.ts` em Windows real (não só em CI Linux) para validar `taskkill /T` e zero órfãos.
- Não ative a compactação por padrão até o benchmark de 3 a 5 tarefas mostrar qualidade igual ou melhor.
