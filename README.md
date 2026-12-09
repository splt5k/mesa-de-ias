# Mesa de IAs

Aplicativo desktop **portable** para Windows: uma sala de deliberação técnica em que Claude, ChatGPT/Codex e Gemini analisam um problema de forma independente, debatem, criticam e revisam — com você como **Presidente da Mesa**. O motor do debate é determinístico (código do app, não uma IA moderadora) e produz um **Quadro Auditável** com consensos, divergências, riscos e pontos a verificar.

## Uso rápido
1. Copie `MesaDeIAs-portable-<versão>.exe` para uma pasta ou pendrive e execute (sem instalação).
2. Na primeira execução defina seu nome e uma senha local.
3. **Conexões** → para cada IA: `Baixar/atualizar CLI` (uma vez, vai para `runtime/clis/`) e `Conectar` (login OAuth oficial no navegador). Use `Testar conexão`.
4. `Nova reunião` (Ctrl+N), ative os participantes, escreva a pauta e clique **Iniciar debate**.

### Etapas do ciclo
1 Análise independente (rodada **cega**, em paralelo) → 2 Revelação simultânea (rótulos anônimos `Participante A/B/C`) → 3 Debate/réplica → 4 Advogado do Diabo (rotativo) → 5 Revisão independente → 6 Conclusão (quadro auditável gerado por código). Você pode **pausar/retomar**, enviar uma **Diretriz do Presidente** (injetada na próxima rodada), **encerrar com relatório** ou abrir um novo ciclo na mesma reunião. Com 1 só participante ativo roda “Análise individual + autocrítica” e o resultado **nunca** é rotulado como consenso multi-IA.

Encerramentos: consenso, consenso parcial, divergência persistente, encerramento manual, limite atingido (rodadas/tempo) e falha de participante. A estagnação (2 rodadas consecutivas sem argumento novo/risco novo, ou ≥85% de similaridade textual) encerra o debate e é registrada com o motivo exato. Quando o debate é interrompido por limite de rodadas ou de tempo sem consenso pleno, o desfecho é “Limite de execução atingido”.

## Modo pendrive (zero rastro)
Tudo fica **ao lado do `.exe`**:
```
MesaDeIAs-portable.exe
config.json            nome, hash scrypt da senha, preferências
data/meetings/<id>/    reuniões, eventos, anexos (snapshots), backups, log de mudanças
data/sessions/         cofre de sessões das CLIs (AES-256-GCM, chave derivada da senha)
data/app-state/        perfil do Electron (userData) — nada em %APPDATA%
data/.session-runtime/ sessão descriptografada, só enquanto o app está desbloqueado (apagada ao bloquear/fechar; resíduos são limpos ao abrir)
runtime/clis/          CLIs portáteis: claude/claude.exe, codex/codex.exe, gemini/agy.exe
```
Se a pasta do `.exe` não for gravável (mídia somente leitura), o app usa `%APPDATA%\MesaDeIAs` e mostra um aviso. Apenas uma instância roda por vez. Mover a pasta inteira para outro PC preserva reuniões e anexos; o histórico abre mesmo offline.

### Senha esquecida
Na tela de desbloqueio use **Esqueci a senha**: a redefinição **apaga `config.json` (hash) e o cofre de sessões** (você precisará reconectar as IAs) e **mantém as reuniões**. Não existe bypass silencioso.

## CLIs e sessões (resultado da Etapa 0 — veja `docs/diagnostico-arquitetura.md`)
| Provedor | Execução | Sessão portátil | Observações |
|---|---|---|---|
| Claude | `claude.exe` nativo (`-p --tools ""`, sem ferramentas) | Arquivo `.credentials.json` em `CLAUDE_CONFIG_DIR` → viaja no pendrive | Imagens, esforço e saída estruturada suportados e validados |
| Codex | `codex.exe` (`exec -s read-only --ephemeral --ignore-user-config`) | `auth.json` em `CODEX_HOME` → viaja no pendrive | Shell desligado (`--disable shell_tool --disable unified_exec -c features.apps=false`, validado: o modelo informa que não há ferramenta de shell) + sandbox read-only + cwd vazio. Sem modelo escolhido usa o padrão da conta |
| Gemini (Antigravity CLI, `agy`) | `agy.exe` (`--input-format stream-json --mode plan --sandbox`, prompt por stdin, `--json-schema`) | Isolada: `USERPROFILE`/`HOME` redirecionados + `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true` (token em arquivo, no cofre). Modo sistema: Gerenciador de Credenciais do Windows (não portátil) | Resposta real validada no modo sistema. O login em sessão isolada depende do seu OAuth Google (não automatizável); imagens não suportadas |

Por padrão a sessão é **isolada** (credenciais dentro do cofre do pendrive). O modo **sistema** reutiliza o login já existente no PC e a CLI do `PATH` — conveniente, mas arquivos como `CLAUDE.md`/hooks do usuário podem contaminar os prompts e a anonimização. Nenhuma API key é usada; nada de scraping de cookies.

Preparar as CLIs fora do app: `npm run prepare:clis -- [claude] [codex] [gemini] [--dir <pasta>/runtime/clis]`.

## Contexto e anexos
Texto/código (`.txt .md .json .yaml .csv .xml .toml .ini .log .ts .tsx .js .py .cs .java .go .rs .sql .html .css .ps1 .sh …`), imagens (`.png .jpg .webp`, só para CLIs que suportam; nos demais aparece “Imagem não enviada: provedor/CLI não suporta neste modo”). PDF/DOCX/XLSX/ZIP/binários aparecem como **“Formato não suportado no MVP (não enviado)”**. Pastas (locais ou UNC `\\servidor\pasta`) são varridas ignorando `.git node_modules dist build .next bin obj __pycache__ .venv`, com árvore de checkboxes. Ctrl+V cola prints (miniatura + lightbox) e textos longos (>1.500 caracteres vira chip), arrastar e soltar funciona com arquivos e pastas. A rodada 1 recebe o contexto completo (com orçamento de caracteres); as seguintes só referência + novos anexos. O manifesto do que foi enviado a cada participante fica em cada card.

## Recursos compartilhados e ações autorizadas
Modo da reunião (aba **Regras & Limites**): `Somente leitura` (padrão) ou `Ação com autorização do Presidente`. As CLIs nunca alteram nada por conta própria; as IAs **propõem** ações (`criar/editar/mover/remover arquivo`, `executar_ssh`, `acao_web`) que entram na **Fila de Aprovação** com preview (diff linha a linha, origem→destino, comando+host, URL/seletor), botões Aprovar / Rejeitar / Editar antes de executar. Execução em fila única (lock anti-colisão), **backup automático** em `backups/` com **Desfazer** (recusado se o arquivo mudou depois) e **Log de Mudanças** encadeado por hash (detecta adulteração) exportável junto ao relatório. Todo caminho é validado dentro da raiz do workspace (bloqueia `..`, caminhos externos e links simbólicos).
- **Workspace local/UNC:** defina em Contexto & Recursos.
- **SSH (`ssh2`):** aba Terminal SSH no dock; credenciais só em memória (não persistem); a saída recente é compartilhada com as IAs; comandos remotos só via fila de aprovação.
- **Navegador interno:** aba Navegador Web (dock ou lado a lado), múltiplas abas, partição isolada dentro de `data/app-state`; `Enviar página à mesa` (URL + texto + screenshot), `Enviar seleção` e sincronização da aba ativa; ações `navegar/clicar/preencher/extrair` só com aprovação; somente http/https.

## Desenvolvimento
```
npm install
npm run dev            # Electron + Vite
npm run typecheck
npm test               # Vitest (mocks apenas em tests/)
MESA_REAL=1 npx vitest run tests/providers.real.test.ts   # integração com as CLIs reais (consome cota)
npm run build:portable # gera release/MesaDeIAs-portable-<versão>.exe (ícone próprio em assets/)
```
Ícone: `assets/icon.svg` → `npm run icons` gera PNGs e `icon.ico` (16–256 px).

## Solução de problemas
- **“CLI não instalada”**: use `Baixar/atualizar CLI` (precisa de internet) ou deixe a CLI no `PATH` com o fallback ativo.
- **“Desconectado/Expirado”**: `Conectar` abre o login oficial; ao trocar de PC pode ser preciso reconectar uma vez.
- **SmartScreen**: o `.exe` não é assinado digitalmente; confirme “Executar assim mesmo”.
- **Antivírus lento no 1º início**: o portable se extrai em `%TEMP%` (somente binários do Electron; nenhum dado seu).
- **Rate limit/timeout**: aparece no card do participante; o debate segue com os demais e nada se perde.

## Limitações conhecidas
Gemini: o login dentro da sessão isolada (OAuth Google) precisa ser feito por você em Conexões; formatos binários/PDF não suportados no MVP; o motor não retoma um ciclo interrompido pelo fechamento do app (a reunião é marcada “Encerrada com falha parcial” com tudo preservado).
