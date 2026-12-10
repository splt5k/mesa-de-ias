// Monta release/MesaDeIAs-portable/MesaDeIAs.exe: launcher nativo com splash + extração única para ./app/ na 1ª vez (preservando data/, config.json e runtime/)
import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const srcDir = resolve('release/win-unpacked');
const outDir = resolve('release/MesaDeIAs-portable');
const buildTmp = resolve('release/.launcher-build');
if (!existsSync(srcDir)) throw new Error('release/win-unpacked não encontrado');

const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
if (!existsSync(csc)) throw new Error('csc.exe (.NET Framework 4.x) não encontrado');

mkdirSync(buildTmp, { recursive: true });
mkdirSync(join(outDir, 'runtime', 'clis'), { recursive: true });

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const buildId = `${pkg.version}-${Date.now()}`;
const csSrc = readFileSync(resolve('scripts/launcher/Launcher.cs'), 'utf8').replace('__BUILD_ID__', buildId);
const csTmp = join(buildTmp, 'Launcher.cs');
const stubExe = join(buildTmp, 'stub.exe');
const zipFile = join(buildTmp, 'payload.zip');
writeFileSync(csTmp, csSrc, 'utf8');

// 1. Compila o launcher nativo (sem janela de console, com ícone do app)
execFileSync(csc, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  `/win32icon:${resolve('assets/icon.ico')}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  '/r:System.IO.Compression.dll',
  `/out:${stubExe}`,
  csTmp
], { stdio: 'inherit' });

// 2. Compacta release/win-unpacked com CompressionLevel.Fastest (extração ultrarrápida na 1ª execução)
rmSync(zipFile, { force: true });
execFileSync('powershell.exe', [
  '-NoProfile', '-Command',
  `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${srcDir.replace(/'/g, "''")}', '${zipFile.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Fastest, $false)`
], { stdio: 'inherit' });

// 3. Limpa arquivos soltos antigos na raiz de release/MesaDeIAs-portable (preservando data/, config.json, runtime/, app/)
const KEEP = new Set(['data', 'config.json', 'runtime', 'app', 'README.md', 'MesaDeIAs.exe']);
for (const entry of readdirSync(outDir)) {
  if (!KEEP.has(entry)) rmSync(join(outDir, entry), { recursive: true, force: true });
}

// 4. Concatena [stub.exe] + [payload.zip] + [offset:u64LE] + [length:u64LE] + ["MESAZIP1"]
const finalExe = join(outDir, 'MesaDeIAs.exe');
const stubSize = statSync(stubExe).size;
const zipSize = statSync(zipFile).size;
const footer = Buffer.alloc(24);
footer.writeBigInt64LE(BigInt(stubSize), 0);
footer.writeBigInt64LE(BigInt(zipSize), 8);
footer.write('MESAZIP1', 16, 'ascii');

await new Promise((res, rej) => {
  const ws = createWriteStream(finalExe);
  ws.on('error', rej);
  const s1 = createReadStream(stubExe);
  s1.on('error', rej);
  s1.pipe(ws, { end: false });
  s1.on('end', () => {
    const s2 = createReadStream(zipFile);
    s2.on('error', rej);
    s2.pipe(ws, { end: false });
    s2.on('end', () => {
      ws.end(footer, res);
    });
  });
});

rmSync(buildTmp, { recursive: true, force: true });
copyFileSync('README.md', join(outDir, 'README.md'));
writeFileSync(join(outDir, 'runtime', 'clis', 'LEIA-ME.txt'), 'CLIs portáteis (claude/claude.exe, codex/codex.exe, gemini/agy.exe (Antigravity CLI)).\r\nPreencha pelo app (Conexões > Avançado > Atualizar CLI) ou copiando as pastas aqui.\r\n');
console.log(`MesaDeIAs.exe (${((stubSize + zipSize + 24) / 1024 / 1024).toFixed(1)} MB) pronto em ${outDir} (build ${buildId})`);
