# Diagnóstico de arquitetura — Mesa de IAs

Gerado na Etapa 0 (2026-12-09) com testes reais neste PC (Windows 11, Node 26.13.1, npm 11.20).

## Ambiente
| Item | Resultado |
|---|---|
| Node / npm | v26.13.1 / 11.20.0 |
| Git | repositório inicializado nesta etapa (a pasta só tinha `Mesa_de_IAs_goal.md`) |
| `claude` | 2.1.337, instalado via npm global; **logado** (claude.ai) |
| `codex` | 0.172.0 (`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`); **logado** (ChatGPT) |
| `gemini` | **não instalado** neste PC. Adaptador implementado a partir da documentação pública da CLI e **não validado em execução real** (declarado na UI como "não validado") |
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

### Gemini CLI (não instalada no PC; baixada para teste)
- `npm run prepare:clis` baixou `@google/gemini-cli@0.73.0` do registro npm (pacote traz `bundle/gemini.js` autocontido) e a execução por Node/`ELECTRON_RUN_AS_NODE=1` foi validada (`--version` → 0.73.0).
- Flags confirmadas com `--help`: `-p/--prompt` (headless; texto de stdin é anexado), `-m`, `-o json`, `--approval-mode default|auto_edit|yolo|plan` (`plan` = somente leitura, usado pelo app). `GEMINI_CLI_HOME` é respeitado (a CLI procura `<home>/.gemini/settings.json`); o `settings.json` com `tools.core: []` é aceito sem erro.
- **Não validado:** login OAuth e resposta real (sem conta autenticada neste PC — a CLI respondeu "Please set an Auth method", como esperado). Imagens e esforço = não suportados/simulados. A tela de Conexões marca o Gemini como "não validado".

## Portabilidade de sessão
| Provedor | Onde fica a credencial | Viaja pronta no pendrive? |
|---|---|---|
| Claude | arquivo em `CLAUDE_CONFIG_DIR` | Sim (validado: arquivo `.credentials.json` existe) — pode exigir re-login se o token expirar |
| Codex | `auth.json` em `CODEX_HOME` | Sim (validado: arquivo) |
| Gemini | `GEMINI_CLI_HOME/.gemini/oauth_creds.json` (documentação pública) | Esperado que sim; **não validado** |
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
