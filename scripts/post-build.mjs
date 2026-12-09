// Monta release/MesaDeIAs-portable/: exe + README.md + runtime/clis/ (pronto para copiar para o pendrive)
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
const out = 'release/MesaDeIAs-portable';
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'runtime', 'clis'), { recursive: true });
const exe = readdirSync('release').find((f) => /^MesaDeIAs-portable-.*\.exe$/.test(f));
if (!exe) throw new Error('exe não encontrado');
copyFileSync(join('release', exe), join(out, exe));
copyFileSync('README.md', join(out, 'README.md'));
writeFileSync(join(out, 'runtime', 'clis', 'LEIA-ME.txt'), 'CLIs portáteis (claude/claude.exe, codex/codex.exe, gemini/agy.exe (Antigravity CLI)).\r\nPreencha pelo app (Conexões > Baixar/atualizar CLI) ou copiando as pastas aqui.\r\n');
console.log('pacote montado em', out);
