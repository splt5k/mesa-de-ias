# Mesa de IAs — Especificação de Construção

> **Missão:** desenvolver um aplicativo desktop portable para Windows (`.exe`) que funcione como uma sala de deliberação técnica entre múltiplas IAs. Elas devem analisar problemas de forma independente, debater, questionar argumentos, corrigir erros e produzir conclusões auditáveis. O proprietário da reunião é o presidente da mesa e mantém a palavra final.

---

## 1. Contexto do projeto e modo de execução

- **Diretório do projeto:** `D:\Dev\DESENVOLVIMENTO\Reuniao-analise`
- **Nome do produto:** **Mesa de IAs**
- **Natureza do produto:** não é um chatbot convencional nem uma interface que apenas consulta vários modelos em paralelo. É um ambiente de debate estruturado, com participantes independentes e um motor de orquestração determinístico controlado pelo aplicativo.
- **Preservação:** antes de alterar qualquer arquivo, inspecione o estado atual do diretório e preserve qualquer trabalho existente sem descartar nada sem justificativa.
- **Execução contínua por etapas:** execute da Etapa 0 até a Etapa 6 de forma incremental, mantendo o projeto compilável e testável ao fim de cada etapa. Registre o diagnóstico da Etapa 0 em `docs/diagnostico-arquitetura.md` e **prossiga automaticamente para a implementação**, interrompendo apenas se houver um bloqueio real que exija ação manual do usuário (por exemplo, login OAuth interativo em uma CLI ainda não autenticada).

---

## 2. Objetivo do produto

Entregar um aplicativo Windows portable (`.exe`) que permita ao proprietário:

- Criar e manter várias reuniões independentes com histórico persistente.
- Conectar sessões oficiais de Claude (Anthropic), ChatGPT/Codex (OpenAI) e Gemini (Google), aproveitando autenticações de conta via CLIs oficiais, sem exigir API Keys como caminho padrão.
- Selecionar o modelo e o esforço de raciocínio de cada participante, quando o provedor suportar.
- Ativar ou desativar participantes em cada reunião sem afetar as demais.
- Enviar mensagens, imagens, arquivos, pastas locais/de rede (`\\servidor\pasta`), sessões SSH e páginas web como contexto e recursos compartilhados da reunião.
- Acompanhar as respostas, o terminal ao vivo de cada IA, os papéis e as etapas do debate em uma única sala.
- Autorizar ou rejeitar ações concretas propostas pelas IAs (criar, editar com diff, mover, remover arquivos, rodar comandos SSH ou interagir em páginas web), mantendo backup automático e log auditável de mudanças.
- Intervir como presidente da mesa, solicitar novas rodadas, pausar, retomar ou encerrar a reunião a qualquer momento.
- Consultar o quadro auditável de consensos, divergências, riscos, pontos a verificar e relatório final.

---

## 3. Stack técnica recomendada e empacotamento portable

Para garantir produtividade, interface moderna, controle robusto de processos filhos (CLIs) e geração confiável de `.exe` portable no Windows:

- **Desktop / Runtime:** Electron + TypeScript (processo principal isolado com `contextIsolation: true`, `nodeIntegration: false`, ponte tipada via `preload` e `app.requestSingleInstanceLock()` obrigatório para evitar duas instâncias corrompendo arquivos no pendrive).
- **Idioma da aplicação:** toda a interface, mensagens de estado/erro, relatórios e instruções padrão enviadas às IAs devem ser em **português do Brasil (pt-BR)**.
- **Interface:** React + Vite + Tailwind CSS (tema escuro profissional).
- **Empacotamento Windows portable:** `electron-builder` configurado com alvo `portable` (gerando executável `.exe` único que roda sem instalador tradicional).
- **Persistência local:**
  - `config.json` para perfil do proprietário, hash da senha, configurações globais e preferências de provedores.
  - Dados de reuniões, mensagens, rodadas, anexos e relatórios em **SQLite** (se compilar limpo para o ABI do Electron no ambiente) **ou** em **repositório JSON atômico** (escrita via arquivo temporário + rename por reunião em `data/meetings/<id>/`). Priorize confiabilidade do build portable sem travar em compilação nativa de `node-gyp`.
- **Testes automatizados:** Vitest para lógica de domínio, motor de debate, parser de saída estruturada, gerenciamento de contexto e persistência.

### Regra de diretório portable (pendrive / zero rastro no PC hospedeiro)

O aplicativo deve funcionar **direto de um pendrive em qualquer Windows com internet, sem instalar nada no computador hospedeiro** e sem espalhar dados em pastas do sistema:

- **Resolução do diretório raiz portable:** quando empacotado com `electron-builder` (`portable`), o executável é extraído em `%TEMP%` em tempo de execução. O app deve resolver o diretório real usando `process.env.PORTABLE_EXECUTABLE_DIR` (em produção) ou a raiz do projeto (em dev) — **nunca** gravar dados em `%TEMP%`.
- **Estrutura ao lado do `.exe` (no pendrive):**
  - `config.json` — perfil, hash da senha e preferências globais.
  - `data/meetings/` — reuniões, históricos, anexos registrados e relatórios.
  - `data/sessions/` — cofre criptografado das sessões autenticadas das CLIs.
  - `data/app-state/` — perfil do Electron (`app.setPath('userData', ...)` apontando para dentro do pendrive para não deixar rastro em `%APPDATA%`).
  - `runtime/clis/` — CLIs portáteis usadas pelo aplicativo.
- **Fallback controlado:** antes de gravar, testar permissão de escrita no diretório do `.exe`. Somente se o local estiver em pasta protegida ou mídia somente-leitura, usar fallback para `%APPDATA%\MesaDeIAs` e exibir alerta claro na interface indicando que o modo portable está em fallback.
- Todas as reuniões, anexos registrados e relatórios devem continuar acessíveis após fechar, mover para outro PC e reabrir o aplicativo, inclusive em **modo offline** (leitura completa do histórico).

---

## 4. Configuração inicial e autenticação local

Na primeira execução (quando `config.json` não existir):

1. Exibir tela de configuração inicial.
2. Solicitar o nome do proprietário.
3. Solicitar a criação de uma senha local de acesso.
4. Criar automaticamente `config.json` armazenando somente o hash seguro da senha (`crypto.scrypt` com salt aleatório por usuário e comparação em tempo constante via `timingSafeEqual`). Nunca salvar a senha em texto puro.
5. Permitir alterar nome e senha posteriormente nas configurações.

### Papel da senha local e proteção no pendrive

- A senha funciona como **trava de acesso local ao abrir o aplicativo** (tela de desbloqueio).
- Como o aplicativo pode circular em pendrive por vários computadores, derivar uma chave simétrica a partir da senha (`scrypt` + `AES-256-GCM`) para **criptografar o cofre de sessões portáteis (`data/sessions/`) em repouso** no pendrive. Ao desbloquear o app, restaurar a sessão em um diretório temporário **dentro do próprio pendrive** (`data/.session-runtime/`, evitando gravar tokens no `%TEMP%` do PC hospedeiro) e **re-criptografar e apagar esse diretório ao bloquear ou fechar o aplicativo** — além de executar limpeza automática de qualquer resíduo na inicialização caso tenha ocorrido fechamento abrupto.
- Nenhuma senha, token ou credencial de provedor pode ser gravada em logs, relatórios ou arquivos de reunião.
- Prever fluxo explícito e documentado de redefinição local caso o proprietário esqueça a senha (redefinindo acesso e limpando o cofre criptografado de sessões sem apagar o histórico de reuniões), nunca bypass silencioso.

---

## 5. Conexão com provedores e sessões (CLIs oficiais)

Provedores desejados:

- **Anthropic / Claude** — via Claude Code CLI (`claude`)
- **OpenAI / ChatGPT** — via Codex CLI (`codex`)
- **Google / Gemini** — via Gemini CLI (`gemini`)

### Premissas de portabilidade (zero instalação no PC hospedeiro)

- **Sem API Key como padrão:** priorizar as sessões autenticadas das contas do usuário por meio das CLIs oficiais.
- **CLIs portáteis no pendrive (`runtime/clis/`):** o aplicativo não pode depender de Node.js nem das CLIs previamente instaladas no Windows hospedeiro. Planeje a execução autossuficiente:
  - Aproveitar o runtime Node já embutido no Electron (`ELECTRON_RUN_AS_NODE=1`) para executar CLIs baseadas em Node (`@anthropic-ai/claude-code` e `@google/gemini-cli`) armazenadas em `runtime/clis/`.
  - Armazenar o binário nativo standalone do Codex (`codex.exe`) em `runtime/clis/codex/`.
  - Prever um script de preparo de build portable (`scripts/prepare-portable-clis`) e/ou ação na tela de conexões para baixar/atualizar cada CLI diretamente para `runtime/clis/` no pendrive (com fallback opcional para usar uma CLI já presente no `PATH` do sistema, caso o usuário prefira).
- **Sessões portáteis no pendrive (`data/sessions/`):**
  - Ao invocar cada CLI, redirecionar as variáveis de diretório de configuração/sessão (ex.: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `HOME`/`USERPROFILE` isolados — validando exatamente quais cada CLI respeita na Etapa 0) para a pasta de sessão do aplicativo, evitando gravar credenciais no perfil do Windows hospedeiro.
  - **Honestidade técnica sobre Windows Credential Manager / DPAPI:** na Etapa 0, testar e documentar quais provedores mantêm a sessão 100% portátil em arquivo (viajando pronta no pendrive para outro PC) e quais vinculam credenciais ao Windows Credential Manager / DPAPI da máquina (exigindo apenas re-login rápido de 1 clique via OAuth oficial no navegador ao trocar de PC, ainda sem instalar nada). Exibir essa característica claramente na UI.
- **Não confundir CLI com sessão do site:** cada CLI tem modelos, flags, limites e suporte a anexos próprios. Antes de codificar cada adaptador, validar no ambiente real (Etapa 0) e documentar em `docs/diagnostico-arquitetura.md`:
  - Comando exato de execução não-interativa, execução via `ELECTRON_RUN_AS_NODE=1` (quando Node) e detecção de versão.
  - Como verificar estado real da autenticação (conectado, desconectado, expirado, erro) e conta identificada, quando exposta.
  - Como acionar fluxo oficial de login/reconexão (OAuth oficial da CLI) gravando no diretório portátil de sessões.
  - Modelos realmente disponíveis e como selecioná-los (quando a CLI não listar modelos dinamicamente, disponibilizar catálogo configurável + campo manual de modelo).
  - Controle de esforço de raciocínio ou equivalente, quando suportado.
  - Suporte real a texto, imagens e arquivos.
  - Tratamento de timeout, rate limit, stderr e códigos de saída.
- **Proibições absolutas:** não usar scraping de cookies, extração de tokens de navegador, automação frágil de sites, nem substituir silenciosamente sessões por API Keys. Não simular suporte a capacidades inexistentes.

### Segurança na invocação das CLIs (obrigatório)

As CLIs de código são agentes capazes de ler/editar arquivos ou rodar comandos no sistema. O aplicativo deve **isolar a execução** de cada participante:

- Invocar cada CLI sempre em **modo não-interativo e sem permissão direta de escrita ou execução de comandos** (usando as flags oficiais de restrição/sandbox/no-tools validadas na Etapa 0 e diretório de trabalho isolado/vazio por chamada).
- Nenhuma IA participante pode alterar arquivos ou executar comandos por conta própria diretamente pela CLI. Quando a reunião estiver em modo **Ação com autorização**, as IAs apenas **propõem ações estruturadas** que passam pela **Fila de Aprovação do Presidente** e são executadas exclusivamente pelo motor controlado do aplicativo.

### Exibição por conexão na interface

- Provedor, caminho/status da CLI e conta identificada (quando disponível).
- Estado real: `Conectado`, `Desconectado`, `Expirado`, `Não instalada` ou `Erro`.
- Capacidades suportadas e não suportadas exibidas explicitamente (ex.: imagens, esforço de raciocínio).
- Seleção de modelo e esforço de raciocínio padrão.
- Ações para testar conexão, conectar/reconectar e desconectar.

---

## 6. Reuniões independentes

O proprietário poderá criar e gerenciar várias reuniões independentes. Cada reunião possui seus próprios:

- Nome, assunto, identificador único e timestamps.
- Participantes ativos (por padrão, conexões prontas podem vir marcadas, mas ativar/desativar na reunião não altera a conexão global nem outras reuniões).
- Modelo e esforço de raciocínio escolhidos por participante naquela reunião.
- Contexto, anexos e seleção de arquivos.
- Limites e regras específicas do debate.
- Histórico completo de ciclos, rodadas, mensagens originais e intervenções do presidente.
- Estado de execução (`Rascunho`, `Em andamento`, `Pausada`, `Concluída`, `Encerrada manualmente`, `Encerrada por limite`, `Encerrada com falha parcial`).
- Quadro de consensos, divergências, riscos e relatório final.

---

## 7. Motor de debate — núcleo do produto

O motor de debate é **determinístico e controlado pelo código do aplicativo**, nunca por uma IA moderadora com autoridade irrestrita. Ele controla a máquina de estados, distribui prompts, exige saída estruturada, registra respostas originais intactas, aplica limites e verifica critérios de encerramento.

### 7.1 Anonimização anti-viés (prompt vs. interface)

- **No prompt enviado às IAs:** os demais participantes nunca são identificados por marca ou modelo ("Claude disse", "GPT disse"). Cada participante recebe um rótulo neutro embaralhado por reunião (`Participante A`, `Participante B`, `Participante C`).
- **Na interface para o proprietário:** cada mensagem mostra claramente o provedor real, o modelo, o papel na rodada e o rótulo anônimo usado no debate.

### 7.2 Contrato de saída estruturada

Para permitir controle determinístico real sem depender de heurísticas frágeis sobre texto livre, o motor instrui cada participante a responder seguindo um **esquema JSON estruturado** (validado pelo aplicativo, com 1 tentativa automática de correção de formato ou fallback seguro preservando o texto bruto + aviso explícito se o modelo não obedecer ao esquema):

- **Rodada 1 (Análise independente):** `interpretacao`, `proposta`, `argumentos[]` (`id`, `tipo`: `fato | hipotese | opiniao`, `texto`), `premissas[]`, `riscos[]`, `duvidas[]`.
- **Rodada de Debate/Réplica e Advogado do Diabo:** `interacoes[]` (`alvo_argumento_id`, `tipo`: `questionamento | contradicao | pedido_evidencia | alternativa | correcao | defesa | critica_advogado_diabo`, `texto`), `novos_riscos[]`, `pontos_sem_dados[]`, `trouxe_argumento_novo` (`boolean`).
- **Rodada de Revisão independente:** `posicao_final`, `mudou_de_opiniao` (`boolean`), `posicao_anterior_revisada`, `argumento_motivador_id`, `justificativa`, `concorda_com_participantes[]`, `divergencias_remanescentes[]`, `incertezas[]`.

Todas as respostas originais (brutas e estruturadas) são salvas integralmente e nunca editadas silenciosamente pelo motor.

### 7.3 Etapas do ciclo de debate

- **Mínimo de participantes:** o ciclo completo de debate exige **2 ou mais** participantes ativos. Se houver apenas **1** participante ativo, avisar explicitamente na interface e permitir rodar somente em modo reduzido (`Análise individual + autocrítica`), sem jamais rotular o resultado como consenso multi-IA.

1. **Etapa 1 — Análise independente (rodada cega):** todas as IAs ativas recebem o mesmo problema e o mesmo contexto autorizado, respondendo em paralelo (respeitando concorrência) sem ver as respostas das demais. As respostas só são reveladas após todas concluírem ou atingirem timeout/falha (exibindo na UI indicador de atividade e tempo decorrido por participante enquanto aguardam).
2. **Etapa 2 — Revelação simultânea:** o motor publica o conjunto de respostas iniciais anonimizadas (`Participante A/B/C`) para os participantes e exibe na sala para o proprietário.
3. **Etapa 3 — Debate e réplica:** as IAs questionam premissas, apontam contradições, pedem evidências, corrigem erros próprios ou alheios e apresentam alternativas. Cada interação referencia um `alvo_argumento_id` específico. Concordâncias vazias ("concordo" sem argumento novo) são sinalizadas pelo motor como sem avanço.
4. **Etapa 4 — Advogado do Diabo (rotativo):** um participante (alternado a cada rodada/ciclo quando houver 2 ou mais participantes ativos) assume obrigatoriamente o papel de crítico da proposta dominante, examinando: premissas não comprovadas, riscos técnicos/operacionais, segurança/privacidade, custos/dependências, escalabilidade/desempenho, casos extremos e alternativas ignoradas. O objetivo é testar a robustez, não discordar por teatro.
5. **Etapa 5 — Revisão independente:** cada IA reavalia sua posição após o debate e a crítica do Advogado do Diabo. Se mudar de opinião, deve indicar qual posição revisou e qual `argumento_motivador_id` justificou a mudança. Se mantiver, deve justificar.
6. **Etapa 6 — Conclusão e relatório:**
   - Primeiro, o motor gera **deterministicamente** a partir dos dados estruturados o **Quadro Auditável da Reunião**: consensos sustentados por argumentos, consensos parciais, divergências persistentes, mudanças de posição registradas, riscos levantados, afirmações que exigem verificação externa e alerta explícito caso os participantes tenham convergido sem apresentar evidências independentes suficientes.
   - Opcionalmente (configurável), o proprietário pode gerar uma **síntese narrativa** redigida por um participante escolhido como relator — sempre rotulada explicitamente como *"Síntese narrativa gerada por [Provedor/Modelo] — confira o quadro auditável"*, sem alterar os registros originais.

### 7.4 Resultados possíveis de encerramento

1. `Consenso alcançado` (nunca forçado; maioria numérica não prova verdade).
2. `Consenso parcial`.
3. `Divergência persistente`.
4. `Encerramento manual` (pelo proprietário).
5. `Limite de execução atingido` (rodadas, tempo ou estagnação).
6. `Falha de um ou mais participantes` (com preservação integral do que foi coletado).

### 7.5 Intervenção do proprietário (Presidente da Mesa)

- **Antes de iniciar:** a mensagem define a pauta inicial do ciclo.
- **Com o debate em pausa ou andamento:** o proprietário pode enviar uma **Diretriz do Presidente**, registrada com destaque no histórico e injetada na próxima rodada para todos os participantes ativos.
- **Após a Etapa 6 concluída:** o proprietário pode enviar uma nova mensagem ou solicitar nova rodada, abrindo um **novo ciclo de debate** na mesma reunião mantendo todo o histórico e os relatórios anteriores.

---

## 8. Controle de execução e prevenção de ciclos infinitos

Implementar limites configuráveis globalmente e ajustáveis por reunião:

- Número máximo de rodadas de debate por ciclo (padrão sugerido: `3` rodadas de réplica, configurável de `1` a `10`).
- Tempo máximo por resposta individual (ex.: `120s`) e tempo máximo total por ciclo.
- Limites de tamanho de contexto e saída por provedor.
- Controle de concorrência por provedor e tratamento de timeout, erro de processo e rate limit (se 1 participante falhar, registrar a falha claramente e permitir seguir com os demais ou encerrar sem perder o histórico).
- **Detecção determinística de estagnação/convergência:**
  - Encerrar antecipadamente se em 2 rodadas consecutivas nenhum participante reportar `trouxe_argumento_novo: true` nem introduzir novos riscos/argumentos distintos (ou se a similaridade textual normalizada indicar repetição).
  - Sempre registrar no relatório o motivo exato do encerramento.
- Controles manuais imediatos: **Iniciar**, **Pausar**, **Retomar** e **Encerrar com relatório**. Ao encerrar, pausar, atingir timeout ou fechar o app, encerrar a **árvore completa de processos filhos** das CLIs no Windows (ex.: `taskkill /PID <pid> /T /F`, já que `child.kill()` sozinho pode deixar processos órfãos) e preservar todos os resultados já coletados.

---

## 9. Contexto, arquivos e anexos (escopo MVP bem definido)

O compositor deve aceitar: texto, imagens, arquivos individuais, múltiplos arquivos e pastas inteiras.

### Gerenciamento de contexto (MVP)

- **Formatos de texto/código suportados no MVP:** `.txt`, `.md`, `.json`, `.yaml`, `.yml`, `.csv`, `.xml`, `.toml`, `.ini`, `.env.example`, `.log` e arquivos de código-fonte comuns (`.ts`, `.tsx`, `.js`, `.jsx`, `.py`, `.cs`, `.java`, `.go`, `.rs`, `.sql`, `.html`, `.css`, `.ps1`, `.sh`).
- **Imagens suportadas no MVP:** `.png`, `.jpg`, `.jpeg`, `.webp` — enviadas apenas aos adaptadores cuja CLI comprovadamente suporte entrada de imagem; nos demais participantes, sinalizar explicitamente `"Imagem não enviada: provedor/CLI não suporta neste modo"`.
- **Formatos não suportados no MVP:** arquivos binários, executáveis e documentos proprietários/complexos sem extrator (ex.: `.pdf`, `.docx`, `.xlsx`, `.zip`) devem aparecer listados como `Formato não suportado no MVP (não enviado)`, nunca fingindo que foram lidos.
- **Pastas inteiras:** ao adicionar uma pasta, varrer recursivamente ignorando automaticamente diretórios de ruído/segurança (`.git`, `node_modules`, `dist`, `build`, `.next`, `bin`, `obj`, `__pycache__`, `.venv`) e arquivos acima do limite configurável; exibir árvore com checkboxes para o proprietário incluir/excluir arquivos antes de rodar.
- **Eficiência e transparência:**
  - Controlar orçamento de caracteres/tamanho por provedor e avisar antes de truncar ou exceder limite.
  - Enviar o contexto completo autorizado na Rodada 1; nas rodadas seguintes, enviar apenas o resumo de referência do contexto já entregue + novos anexos/deltas, evitando reenviar pastas inteiras repetidamente.
  - **Portabilidade de anexos no pendrive:** salvar snapshot dos conteúdos extraídos e cópia das imagens anexadas dentro de `data/meetings/<id>/attachments/` (respeitando limite configurável por reunião), para que ao abrir o pendrive em outro computador os anexos e o histórico continuem íntegros mesmo que o caminho original do PC anterior não exista mais.
  - Registrar por rodada exatamente quais arquivos foram enviados a cada participante.

### 9.1 Recursos compartilhados, terminal ao vivo e ações com autorização

Para permitir que a reunião evolua de análise passiva para **Sala de Guerra colaborativa** sem perder segurança nem controle:

- **Terminal ao vivo por IA:**
  - Capturar `stdout` e `stderr` em tempo real de cada processo CLI e exibir em um **painel inferior retrátil** (com filtro por participante, busca, botão copiar e limpar).
  - Durante a Rodada 1 (cega), o proprietário pode acompanhar o terminal ao vivo para verificar progresso/execução (com opção de ocultar prévia se preferir evitar spoiler antes da revelação simultânea).
- **Política de permissão por reunião:**
  - `Somente leitura` (padrão seguro): nenhuma alteração em arquivos, SSH ou Web é permitida.
  - `Ação com autorização do Presidente`: as IAs podem propor ações estruturadas (`criar_arquivo`, `editar_arquivo`, `mover_arquivo`, `remover_arquivo`, `executar_ssh`, `acao_web`), mas **nenhuma ação mutável executa sem o clique explícito do proprietário**.
- **Recursos compartilhados acessíveis a todos os participantes da reunião:**
  1. **Workspace local ou pasta de rede (UNC `\\servidor\compartilhamento`):** todas as IAs enxergam a mesma árvore/estado atual e podem propor leitura, criação, edição, movimentação ou remoção dentro do escopo autorizado (sempre validando que o caminho permanece dentro da raiz compartilhada).
  2. **Conexão SSH compartilhada:** cliente SSH integrado (ex.: `ssh2`) vinculado à reunião, com terminal interativo/ao vivo visível na tela. Credenciais/chaves ficam somente em memória ou protegidas no cofre criptografado da sessão (nunca em texto puro nem em logs). Todas as IAs recebem o histórico recente de saídas do terminal SSH e podem propor comandos remotos na fila de aprovação.
  3. **Navegador Web interno compartilhado (pesquisa em conjunto):** navegador embutido no aplicativo (Electron `WebContentsView`/`webview` com `partition` isolada dentro do pendrive, sem tocar no navegador do PC hospedeiro) que pode abrir em **modo tela dividida (lado a lado com a sala de debate)** ou no dock inferior. O proprietário navega livremente (múltiplas abas, barra de endereço/pesquisa, voltar/avançar/recarregar) enquanto debate simultaneamente com as IAs; pode clicar em `Enviar página atual à mesa`, enviar trecho selecionado ou ativar sincronização da aba ativa (enviando URL, texto limpo extraído e screenshot quando suportado). As IAs podem propor abrir URLs, pesquisar ou interagir (`navegar`, `clicar`, `preencher`, `extrair`) mediante aprovação na fila.
- **Fila de Aprovação, Lock anti-colisão, Diff, Backup e Log de Mudanças:**
  - **Lock de execução:** nunca executar duas ações concorrentes no mesmo recurso; cada ação aprovada roda em fila única pelo executor do aplicativo e o resultado atualizado é devolvido para todas as IAs na rodada seguinte.
  - **Preview obrigatório antes de aprovar:** exibir diff linha a linha para edições de arquivo, origem→destino para mover/remover, comando exato + host para SSH e URL/ação/seletor para Web, com botões `Aprovar`, `Rejeitar` e `Editar antes de executar`.
  - **Backup automático e Rollback:** antes de sobrescrever, mover ou remover qualquer arquivo local/de rede, salvar backup automático em `data/meetings/<id>/backups/` com botão `Desfazer / Restaurar`.
  - **Log de Mudanças imutável:** registrar cada proposta e execução (ID, participante que propôs, decisão do Presidente, timestamp, recurso/alvo, diff antes/depois, saída e status) em trilha auditável exportável junto com o relatório da reunião.

---

## 10. Interface e identidade visual

Interface desktop escura, limpa, moderna e organizada — com estética de **sala de deliberação executiva/técnica**, não de chat genérico.

### Identidade visual e ícone do aplicativo
- **Conceito visual:** criar identidade própria para o **Mesa de IAs** inspirada em uma mesa redonda/conselho deliberativo com múltiplos nós convergindo para o centro (representando as IAs independentes ao redor da mesa sob coordenação do presidente).
- **Ícone oficial do produto:** gerar um ícone vetorial limpo (`assets/icon.svg`), exportado em PNGs de alta resolução (`256x256`, `512x512`) e empacotado em `assets/icon.ico` (multi-resolução: 16, 32, 48, 64, 128, 256px), configurado no `electron-builder` (ícone do `.exe` portable), na janela do Electron, na barra de tarefas e na tela de abertura/desbloqueio — nunca deixar o ícone padrão do Electron.
- **Sistema visual consistente:**
  - Base escura de alto contraste e conforto prolongado (grafite/ardósia profundo, superfícies em camadas sutis, bordas discretas, sem visual "neon de jogo").
  - Tipografia limpa para leitura técnica densa (sans-serif moderna na UI + monoespaçada para trechos de código, JSON e referências de arquivo).
  - **Cores semânticas fixas e consistentes** para leitura instantânea: consenso (verde sóbrio), divergência/risco (âmbar/vermelho sóbrio), Advogado do Diabo (destaque próprio discreto), Presidente da Mesa (acento principal da marca) e estado neutro/aguardando.
  - Identificação discreta por provedor (badges limpos para Claude, OpenAI/Codex e Gemini) sem poluir o foco no argumento.

### Responsividade, DPI e múltiplos tamanhos de monitor
Como o aplicativo portable rodará em máquinas diferentes (de notebooks `1366×768` com escala 125%/150% do Windows até monitores Full HD, QHD, 4K e ultrawide, além de janelas divididas lado a lado):
- **Zero rolagem horizontal na estrutura principal** e janela com tamanho mínimo utilizável (`860×600`), respeitando automaticamente a escala/DPI do Windows (100% a 175%).
- **Comportamento adaptativo das 3 colunas:**
  - `≥ 1440px` (Full HD/QHD/4K/Ultrawide): 3 colunas visíveis, com largura máxima confortável para leitura dos cards na área central (sem esticar parágrafos de ponta a ponta) e painéis laterais recolhíveis manualmente.
  - `1024px–1439px` (notebooks padrão / escala 125%–150%): painel direito recolhido por padrão em drawer lateral acessível por botão, preservando espaço generoso para a sala de debate.
  - `< 1024px` (janela compacta / meia tela): barra lateral esquerda e painel direito viram drawers sobrepostos sob demanda, e o painel de participantes assume layout compacto/colapsável.
- **Persistência visual:** lembrar tamanho da janela e preferência de painéis abertos/recolhidos entre execuções (com clamp automático se o monitor do novo PC for menor que o anterior, nunca abrindo janela fora da tela).

### Barra lateral esquerda
- Botão `Nova reunião` (`Ctrl+N`).
- Busca rápida de reuniões (`Ctrl+K`) e filtro (todas / fixadas / arquivadas).
- Lista/histórico de reuniões com indicador de estado e menu de ações por reunião: **renomear**, **fixar**, **duplicar configuração**, **arquivar** e **excluir** (com confirmação).
- Acessos para `Conexões`, `Configurações` e `Perfil do proprietário` (com botão de **Bloquear agora** — `Ctrl+L` — e opção de bloqueio automático por inatividade configurável, essencial ao usar o pendrive em PCs de terceiros).
- Indicador discreto de status da rede (`Online` / `Offline — modo leitura`).

### Painel de participantes (topo ou subpainel dedicado da reunião)
Para cada participante configurado:
- Nome do provedor, conta/sessão conectada e status real.
- Seletor de modelo e de esforço de raciocínio (ou aviso explícito quando não suportado).
- Toggle para ativar/desativar na reunião atual.
- Indicador em tempo real de estado (`Aguardando`, `Analisando`, `Respondido`, `Erro/Timeout`) e papel atual (`Analista`, `Debatedor`, `Advogado do Diabo`, `Revisor`).
- Atalho para gerenciar conexões.

### Área central (Sala de debate)
- Cabeçalho com nome, assunto, estado da reunião, ciclo/rodada atual, duração e filtros rápidos (por etapa, por participante, só Advogado do Diabo ou busca no texto da reunião).
- Linha do tempo visual das etapas (1 a 6) mostrando em que fase o motor está.
- Feed estruturado por etapa/rodada com cards por participante exibindo provedor, modelo, rótulo anônimo, papel e abas/toggle entre **visão estruturada** (proposta, argumentos, riscos, dúvidas, mudança de opinião) e **resposta original bruta**.
- **Leitura rica e produtividade:**
  - Renderização completa de Markdown (listas, tabelas e blocos de código com destaque de sintaxe e botão `Copiar código`).
  - Botão de copiar em cada card/argumento e miniaturas clicáveis para anexos no histórico (**lightbox com zoom** para imagens e **modal de leitura** para textos colados e arquivos).
  - **Auto-scroll inteligente:** acompanha novas respostas, mas pausa automaticamente se o usuário rolar para cima (exibindo botão flutuante `Ir para o final`).
  - Notificação visual/sistema discreta quando uma rodada longa ou o ciclo concluir com a janela em segundo plano.
- Destaque visual claro para intervenções do proprietário (`Presidente da Mesa`).

### Painel direito (Quadro da reunião)
- Abas organizadas para não poluir a tela:
  1. **Resumo & Veredito:** consensos, consensos parciais, divergências, riscos residuais, pontos a verificar, próximas ações, botão `Copiar relatório` e exportação em **Markdown (`.md`)** e **JSON (`.json`)**.
  2. **Contexto & Recursos:** lista/árvore de arquivos, pasta local/de rede compartilhada (UNC), textos colados, imagens (com miniatura e lightbox), estado da conexão SSH e página Web vinculada, além do manifesto de envio por participante.
  3. **Ações & Log:** fila de ações pendentes de aprovação (com preview de diff, botões `Aprovar` / `Rejeitar` / `Desfazer`) e log cronológico imutável de todas as mudanças executadas na reunião.
  4. **Regras & Limites:** modo de permissão (`Somente leitura` vs. `Ação com autorização`), ajustes de rodadas, timeout, orçamento de contexto e modo de relatoria da reunião atual.

### Painel inferior retrátil (Console e Recursos ao Vivo)
- Dock recolhível estilo IDE (aberto sob demanda pelo proprietário) com abas:
  - **Terminal das IAs:** stream ao vivo de `stdout`/`stderr` de cada CLI em execução, com seletor por participante, busca e cópia.
  - **Terminal SSH:** console da sessão SSH compartilhada da reunião (quando conectada), com indicação de host/usuário e botão de desconectar rapidamente.
  - **Navegador Web:** modo compacto no dock **ou** botão `Expandir lado a lado (Split View)` para pesquisar em conjunto simultaneamente com o debate, com múltiplas abas, barra de endereço/busca, voltar/avançar/recarregar, `Enviar página à mesa` e `Enviar seleção`.

### Compositor inferior (interação moderna sem fricção)
- **Campo de mensagem inteligente:** cresce automaticamente até uma altura máxima com rolagem interna (`Enter` envia ou `Ctrl+Enter` configurável; `Shift+Enter` quebra linha) e **autosave de rascunho** por reunião.
- **Colar imagem/print direto do clipboard (`Ctrl+V`):** gera automaticamente **miniatura (thumbnail)** acima do campo com botão `×` para remover e clique para **ampliar em lightbox**.
- **Colar texto grande (`Ctrl+V` acima de ~1.500 caracteres ou muitas linhas):** converte automaticamente em um **card/chip de texto anexado** (ex.: `Texto colado • 4.200 chars / 98 linhas`) para não poluir o campo, com botão para **visualizar/editar em modal** ou expandir inline.
- **Arrastar e soltar (Drag & Drop):** aceitar arrastar imagens, arquivos múltiplos ou **pastas inteiras** direto para a área da sala/compositor (com overlay visual destacando a zona de soltar; usar `webUtils.getPathForFile()` no preload do Electron para compatibilidade com `contextIsolation`).
- Botões explícitos para anexar imagem, anexar arquivo(s) e adicionar pasta.
- Controles de execução: `Iniciar debate`, `Pausar`, `Retomar`, `Encerrar agora` e `Enviar`.
- **Atalhos essenciais:** `Ctrl+N` (nova reunião), `Ctrl+K` (buscar reunião), `Ctrl+L` (bloquear tela), `Esc` (fechar modais/lightbox).

---

## 11. Arquitetura técnica modular

Manter responsabilidades estritamente separadas:

```text
src/
  main/                  # Processo principal Electron (IPC, ciclo de vida, janela, diretórios)
  preload/               # Ponte IPC tipada e segura
  renderer/              # Interface React (sala, painéis, conexões, configurações)
  core/
    auth/                # Hash scrypt, config.json, validação de senha
    meetings/            # CRUD de reuniões, ciclos, histórico e exportação MD
    debate/              # Máquina de estados determinística, prompts, anonimização, parser JSON, convergência, relatório
    context/             # Scanner de pastas (local/UNC), filtros, orçamento de tamanho, manifesto de envio
    actions/             # Fila de aprovação, lock de execução, diff, backup/rollback e log de mudanças
    resources/           # Conectores de recursos compartilhados (workspace local/UNC, SSH via ssh2, ponte WebView)
    providers/           # Interface comum ProviderAdapter + adaptadores isolados (claude, codex, gemini) + stream de terminal
    storage/             # Persistência local (SQLite ou JSON atômico) + resolução de diretório portable
    logging/             # Logs estruturados com redação obrigatória de segredos
tests/                   # Testes unitários e de integração (Vitest)
docs/                    # Diagnóstico técnico, decisões arquiteturais e guia de uso
```

- A interface (`renderer`) nunca chama CLIs nem acessa disco diretamente; tudo passa pelo IPC tipado.
- Os adaptadores compartilham uma interface comum (`ProviderAdapter`), mas expõem explicitamente suas capacidades (`ProviderCapabilities`) sem esconder limitações reais.
- Adicionar um novo provedor no futuro deve exigir apenas implementar um novo adaptador e registrá-lo no registro de provedores.

---

## 12. Segurança e confiabilidade

- Nunca armazenar senhas em texto puro nem registrar tokens/senhas/chaves em logs.
- Validar caminhos de arquivos/pastas (prevenir path traversal e leitura fora do selecionado pelo usuário).
- Nunca executar código de arquivos anexados.
- Garantir encerramento limpo de processos filhos das CLIs no Windows e limpeza de diretórios temporários de sessão descriptografada ao cancelar, pausar, bloquear ou fechar o aplicativo (sem deixar rastros no PC hospedeiro).
- Tratar falhas individuais sem corromper o banco nem perder o histórico da reunião.
- Nunca transmitir arquivos sem que estejam listados no contexto autorizado pelo usuário.

---

## 13. Plano de execução incremental

### Etapa 0 — Diagnóstico real do ambiente e arquitetura
1. Inspecionar `D:\Dev\DESENVOLVIMENTO\Reuniao-analise`, estado do Git (inicializar repositório se ainda não existir) e versões de Node/npm.
2. Verificar as CLIs (`claude`, `codex`, `gemini`) no ambiente e validar:
   - Flags oficiais reais de execução não-interativa, restrição de ferramentas (read-only/no-tools), seleção de modelo, esforço de raciocínio e suporte a anexos/imagens.
   - Viabilidade de empacotamento/execução portátil em `runtime/clis/` (via `ELECTRON_RUN_AS_NODE=1` para CLIs Node e binário standalone para `codex.exe`).
   - Comportamento real de isolamento de sessão (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME` / `HOME`) para confirmar quais sessões viajam prontas no pendrive e quais dependem de DPAPI/re-login OAuth ao mudar de PC.
3. Registrar achados, limitações confirmadas e decisões técnicas em `docs/diagnostico-arquitetura.md`.
4. Prosseguir automaticamente para a Etapa 1.

### Etapa 1 — Fundação do aplicativo portable
- Setup Electron + TypeScript + React + Vite + Tailwind + Vitest + `electron-builder` (alvo `portable`).
- Resolução de diretório de dados portable com fallback seguro.
- Tela de configuração inicial + autenticação local (`scrypt`) + `config.json`.
- Camada de persistência local e CRUD de reuniões independentes.
- Identidade visual, logotipo e ícone oficial (`assets/icon.svg` e `assets/icon.ico` multi-resolução) aplicados na janela, barra de tarefas e build `electron-builder`.
- Layout principal completo (barra lateral, painel de participantes, área central, painel direito, compositor) com tema escuro profissional.

### Etapa 2 — Conectores das CLIs oficiais
- Interface `ProviderAdapter` e registro de provedores.
- Adaptadores reais para Claude Code, Codex CLI e Gemini CLI baseados nas flags validadas na Etapa 0, com isolamento de execução (sem escrita/shell) e cancelamento seguro de processo.
- Tela de gerenciamento de conexões com detecção de CLI, estado real, capacidades explícitas, seleção de modelo/esforço e teste de conexão.

### Etapa 3 — Reuniões, contexto, terminal ao vivo e ações autorizadas
- Configuração independente de participantes/modelos e modo de permissão (`Somente leitura` vs. `Ação com autorização`) por reunião.
- Gerenciador de contexto (texto, clipboard com miniatura/chip, drag & drop, imagens, arquivos, pastas locais e pastas de rede UNC `\\servidor\pasta` com filtros e árvore de seleção).
- Painel retrátil de **Terminal ao vivo das IAs** (stream em tempo real de `stdout`/`stderr`).
- **Fila de Ações Autorizadas** para workspace local/UNC (`criar`, `editar` com diff visual, `mover`, `remover`), com lock anti-colisão, backup automático/rollback e **Log de Mudanças imutável**.
- Persistência completa (incluindo snapshots de anexos) e navegação em modo offline.

### Etapa 4 — Motor de debate determinístico
- Máquina de estados completa: Rodada cega → Revelação simultânea → Debate/Réplica → Advogado do Diabo rotativo → Revisão independente → Conclusão auditável.
- Anonimização de participantes nos prompts (`Participante A/B/C`).
- Validação do schema JSON com fallback seguro, suporte a propostas de ações estruturadas no modo autorizado e preservação do texto bruto.
- Detecção determinística de repetição/convergência, limites configuráveis, pausa/retomada, intervenção do presidente e encerramento manual com relatório.
- Exportação do relatório final em Markdown e JSON (incluindo trilha do log de mudanças).

### Etapa 5 — Qualidade do núcleo e primeiro build portable `.exe`
- Suíte de testes automatizados (`Vitest`) cobrindo: autenticação local/cofre, persistência, filtros de contexto (local/UNC), fila de aprovação + diff + backup/rollback + log de mudanças, rodada cega, anonimização, rotação do Advogado do Diabo, parser com fallback, detecção de estagnação, limites e tolerância a falha de um participante.
- Validação de build portable (`npm run build:portable`), verificando geração do `.exe` com ícone oficial e inicialização limpa.

### Etapa 6 — Recursos compartilhados avançados (SSH e Navegador Web) e entrega final
- **Recurso SSH compartilhado:** integração com `ssh2`, tela de conexão com credenciais protegidas (memória/cofre), aba `Terminal SSH` ao vivo, compartilhamento de saídas com todas as IAs e execução de comandos remotos exclusivamente via Fila de Aprovação + Log de Mudanças.
- **Recurso Navegador Web interno compartilhado:** navegador embutido no Electron (com `partition` isolada no pendrive) exibível em **tela dividida (lado a lado com o debate)** ou no dock, com múltiplas abas, controles de navegação para o proprietário, botões `Enviar página à mesa` / `Enviar seleção` (URL + texto extraído + screenshot) e execução de ações propostas pelas IAs mediante aprovação.
- Testes automatizados dos novos módulos, atualização do build portable final e documentação completa em `README.md` (uso, modo pendrive, recursos compartilhados, pré-requisitos das CLIs, limitações conhecidas por provedor e solução de problemas).

---

## 14. Regras de trabalho e validação

- Não inventar capacidades de CLIs, APIs ou assinaturas.
- Não substituir silenciosamente sessões por API Keys nem fazer scraping de navegador.
- **Produção vs. testes:** é estritamente proibido simular respostas ou estados de autenticação na aplicação real. Adaptadores fake/mock são permitidos **exclusivamente na suíte de testes automatizados** (`tests/`) para validar o motor de debate sem consumir cota real.
- Não declarar nenhuma etapa concluída sem rodar typecheck, testes pertinentes e verificação de build.
- Fazer commits locais pequenos e descritivos em português ao fim de cada etapa (se o repositório Git existir ou for inicializado). Nunca incluir trailers de coautoria ou atribuição de IA em mensagens de commit. Só fazer push se houver remoto configurado e for explicitamente solicitado.

---

## 15. Critérios de aceitação

O projeto estará concluído quando:

1. O build gerar o pacote portable (`.exe` com ícone oficial próprio — não o padrão do Electron — e pasta `runtime/clis/` pronta ou preparável) para Windows, rodando direto de outro diretório/pendrive via `PORTABLE_EXECUTABLE_DIR` sem exigir instalação no PC hospedeiro nem deixar dados espalhados no sistema.
2. A configuração inicial criar `config.json` com senha em hash `scrypt` (nunca texto puro), o desbloqueio local funcionar e o cofre de sessões portáteis (`data/sessions/`) ficar criptografado em repouso.
3. Reuniões independentes puderem ser criadas, fechadas, movidas junto com o pacote portable e reabertas em outro local preservando todo o histórico, inclusive offline.
4. Os conectores funcionarem com CLIs portáteis em `runtime/clis/` (com fallback opcional para `PATH`), isolarem sessões no diretório portable, exibirem capacidades/limitações reais (incluindo o que viaja pronto vs. o que pede OAuth ao trocar de PC) e executarem sem permissão de escrita/shell no sistema.
5. O usuário puder escolher participantes, modelos e esforço de raciocínio (quando suportado) por reunião.
6. Texto, imagens, arquivos e pastas forem gerenciados com filtros, transparência do que foi enviado a cada participante e sem fingir leitura de formatos não suportados.
7. O motor executar rodada cega com anonimização no prompt, revelação simultânea, réplicas vinculadas a argumentos, Advogado do Diabo rotativo, revisão com justificativa e conclusão auditável.
8. Limites de rodadas, timeout, detecção de estagnação, pausa/retomada, intervenção do presidente e encerramento manual funcionarem sem deixar processos órfãos nem perder dados.
9. Falha de um participante não derrubar a reunião nem apagar resultados já coletados.
10. O painel de terminal ao vivo exibir a saída das CLIs em tempo real, e os recursos compartilhados (pasta local/rede UNC, SSH e página web) operarem sob a Fila de Aprovação com preview/diff, lock anti-colisão, backup/rollback para arquivos e Log de Mudanças auditável.
11. A interface ser responsiva (de notebooks 1366×768 com escala DPI a monitores 4K/ultrawide), com clipboard de imagens/textos longos e drag & drop funcionando sem fricção.
12. A suíte de testes automatizados, o typecheck e o build portable final passarem sem erros.
