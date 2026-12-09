# Diagnóstico de arquitetura — Mesa de IAs

Gerado na Etapa 0 (2026-12-09) com testes reais neste PC (Windows 11, Node 26.13.1, npm 11.20).

## Ambiente
| Item | Resultado |
|---|---|
| Node / npm | v26.13.1 / 11.20.0 |
| Git | repositório inicializado nesta etapa (a pasta só tinha `Mesa_de_IAs_goal.md`) |
| `claude` | 2.1.337, instalado via npm global; **logado** (claude.ai) |
| `codex` | 0.172.0 (`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`); **logado** (ChatGPT) |
| `gemini` | **Antigravity CLI (`agy`) 1.5.27**, instalada e logada neste PC. Resposta real validada (sessão do sistema e teste automatizado `MESA_REAL=1`); login em sessão isolada depende do OAuth do usuário |
| Electron | 45.x, `electron-builder` 26 (alvo `portable`), ícone embutido pelo rcedit |

## Achados por CLI (validados)

### Claude Code
- O pacote npm `@anthropic-ai/claude-code` **não é mais script Node**: `bin/claude.exe` é binário nativo. Logo, `ELECTRON_RUN_AS_NODE=1` **não se aplica** ao Claude. Em `runtime/clis/claude/` o app espera `claude.exe`.
- Comando não-interativo validado: `claude -p --tools "" --no-session-persistence --output-format json --disable-slash-commands --strict-mcp-config --setting-sources "" [--model X] [--effort low|medium|high|xhigh|max] [--json-schema '<schema>']`, prompt via **stdin**.
  - `--tools ""` remove todas as ferramentas (sem escrita, shell ou leitura de disco): atende "sem permissão de escrita/shell".
  - `--json-schema` devolve `structured_output` no JSON final (validado com `{"resposta":"ok"}`).
  - `--bare` **não** é usável: desliga OAuth/keychain (exige API key).
- Estado de autenticação: `claude auth status` → JSON (`loggedIn`, `authMethod`, e-mail quando disponível). Login: `claude auth login` (OAuth oficial no navegador).
- Isolamento: `CLAUDE_CONFIG_DIR` é respeitado (diretório vazio → `loggedIn:false`). A credencial é **arquivo** (`.credentials.json` + lock) dentro do diretório de config → **sessão viaja no pendrive** (dentro do cofre criptografado), sem DPAPI.
- Imagens: via `--input-format stream-json` com bloco `image` base64 (implementado; ver testes do adaptador).
- Modelos: aliases `sonnet`/`opus`/`haiku` ou id completo; sem listagem dinâmica → catálogo configurável + campo manual.

### Codex CLI
- Binário nativo `codex.exe` (vai em `runtime/clis/codex/`).
- Comando validado: `codex exec --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules -s read-only --json -C <dir-vazio> [-m modelo] [-c model_reasoning_effort="high"] [--output-schema arq.json] [-i img] -`, prompt via stdin. Saída JSONL; a resposta é o `item.completed` com `item.type == "agent_message"`.
  - O `config.toml` do usuário define um modelo que a conta ChatGPT rejeita (`gpt-6.2-sol`); com `--ignore-user-config` e **sem `-m`** funciona (modelo padrão da conta). O app só passa `-m` se o usuário escolher.
  - `--output-schema` validado (modo estrito: todas as propriedades `required`, `additionalProperties:false`; os schemas do app seguem isso).
- Autenticação: `codex login status`; login `codex login`. Isolamento: `CODEX_HOME` respeitado (vazio → "Not logged in"). Credencial em `auth.json` (arquivo) → **portátil**. O Codex recusa criar helpers sob `%TEMP%`; o app usa diretórios dentro do pendrive.
- **Shell desligado (validado):** `codex features list` expõe `shell_tool` e `unified_exec`; com `--disable shell_tool --disable unified_exec -c features.apps=false` o modelo respondeu que a sessão não tem ferramenta de shell (sem isso, tentava executar via PowerShell/`codex_apps`). Somado a `-s read-only` e cwd vazio no pendrive, a execução ocorre sem escrita/shell.

### Gemini = Antigravity CLI (`agy`) — substitui o Gemini CLI antigo
- Instalada no PC (`%LOCALAPPDATA%\agy\bin\agy.exe`, v1.5.27) e logada na conta Google do usuário. O `@google/gemini-cli` (npm) foi abandonado: o fluxo de contas Google passou para o `agy`.
- Headless validado: `agy --input-format stream-json --output-format stream-json --mode plan --sandbox -p=` com o prompt por stdin como `{"event":"user","message":{"content":"..."}}` (o argumento `-p` não aceita prompt grande: limite de linha de comando do Windows; stdin aceitou 48 mil caracteres). Resposta no evento `result` (`response`, `structured_output`, `denied_actions`).
- `--json-schema` nativo (volta `structured_output`). `--model <família>-<esforço>` (ex.: `gemini-4-carbon-high`); `--effort` conflita com ids que já têm sufixo, então o app compõe o id. Carbon não tem `xhigh`.
- Somente leitura: `--mode plan --sandbox` em pasta vazia; teste pedindo para criar arquivo: nada foi criado e a ação saiu em `denied_actions`.
- Isolamento: `ANTIGRAVITY_GEMINI_DIR`/`ANTIGRAVITY_APP_DATA_DIR`/`GEMINI_CLI_HOME` NÃO relocam o estado; o que funciona é sobrescrever `USERPROFILE`/`HOME` (a CLI então pede login: "Please sign in"). `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true` força o token em arquivo (por padrão vai ao Gerenciador de Credenciais, `gemini:antigravity`). O cofre ignora conversas/caches/binários do `agy` (`VAULT_SKIP`).
- Status: `agy usage` (sem login imprime "Please sign in"; logado lista limites).
- **Não automatizável:** o OAuth Google dentro do perfil isolado (o app abre o `agy` interativo num console; o usuário aprova no navegador). Imagens = não suportadas.

## Portabilidade de sessão
| Provedor | Onde fica a credencial | Viaja pronta no pendrive? |
|---|---|---|
| Claude | arquivo em `CLAUDE_CONFIG_DIR` | Sim (validado: arquivo `.credentials.json` existe) — pode exigir re-login se o token expirar |
| Codex | `auth.json` em `CODEX_HOME` | Sim (validado: arquivo) |
| Gemini (agy) | token em arquivo sob `USERPROFILE`/.gemini (com `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`); padrão = Gerenciador de Credenciais | Isolada: esperado que sim (login não automatizável); sistema: não portátil |
O app nunca extrai tokens: só empacota/criptografa (AES-256-GCM) o diretório de sessão que a própria CLI gravou.

## Decisões técnicas
1. **Persistência: JSON atômico** (temp+rename) em `data/meetings/<id>/` + `events.jsonl` append-only. SQLite nativo foi descartado (ABI Electron × Node 26 / `node-gyp`).
2. **`src/core/**` sem import de `electron`** → Vitest roda em Node puro.
3. Prompt sempre por **stdin** (limite de linha de comando e injeção no Windows); `shell:false`; `.cmd` do PATH é resolvido para o executável/script real.
4. Encerramento de processos por `taskkill /PID <pid> /T /F`.
5. Cwd de cada chamada = diretório vazio único em `data/.sandbox/` (dentro do pendrive).
6. Modo de sessão por provedor: `isolada` (padrão, `data/.session-runtime`) ou `sistema` (reutiliza o login do PC; avisa que CLAUDE.md/hooks do usuário podem contaminar a anonimização).
7. Schemas JSON enviados nativamente (`--json-schema` / `--output-schema`) **e** validados no app, com 1 correção automática e fallback preservando o texto bruto.
8. Navegador interno: `WebContentsView` com `partition` persistente em `data/app-state`.
9. Ícone: `assets/icon.svg` → `@resvg/resvg-js` → PNGs + `.ico` (16–256) via `png-to-ico` (`npm run icons`).
