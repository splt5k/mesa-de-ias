// Autocontido (sem imports relativos) para ser executável também por scripts/prepare-portable-clis.mjs.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';

export type CliId = 'claude' | 'codex' | 'gemini';

export const PINNED_CLI_VERSIONS: Record<CliId, string> = {
  claude: process.env.MESA_CLAUDE_VERSION || 'latest-pinned',
  codex: process.env.MESA_CODEX_VERSION || 'latest-pinned',
  gemini: process.env.MESA_GEMINI_VERSION || 'local-agy'
};

interface VersionRecord {
  version: string;
  pinned: string;
  source: string;
  updatedAt: string;
}

function recordVersion(destDir: string, id: CliId, info: { version: string; source: string }): void {
  const file = join(destDir, 'versions.json');
  let data: Record<string, VersionRecord> = {};
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') data = parsed;
    }
  } catch {
    /* ignora arquivo invalido */
  }
  data[id] = {
    version: info.version,
    pinned: PINNED_CLI_VERSIONS[id],
    source: info.source,
    updatedAt: new Date().toISOString()
  };
  mkdirSync(destDir, { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}

interface PackageRef { pkg: string; pick: 'latest' | 'win32-x64-suffix' }
const SOURCES: Record<CliId, PackageRef> = {
  claude: { pkg: '@anthropic-ai/claude-code-win32-x64', pick: 'latest' },
  codex: { pkg: '@openai/codex', pick: 'win32-x64-suffix' },
  gemini: { pkg: '', pick: 'latest' } // Antigravity CLI (agy.exe): sem pacote npm; copiada da instalação local
};

function findFile(dir: string, names: string[], depth = 6): string | null {
  if (!existsSync(dir) || depth < 0) return null;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && names.includes(e.name.toLowerCase())) return join(dir, e.name);
  }
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const r = findFile(join(dir, e.name), names, depth - 1);
      if (r) return r;
    }
  }
  return null;
}

async function tarballUrl(ref: PackageRef): Promise<{ url: string; version: string }> {
  const enc = ref.pkg.replace('/', '%2F');
  const res = await fetch(`https://registry.npmjs.org/${enc}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } });
  if (!res.ok) throw new Error(`Registro npm respondeu ${res.status} para ${ref.pkg}`);
  const meta = (await res.json()) as { 'dist-tags': Record<string, string>; versions: Record<string, { dist: { tarball: string } }> };
  let version = meta['dist-tags'].latest;
  if (ref.pick === 'win32-x64-suffix') {
    const cands = Object.keys(meta.versions).filter((v) => v.endsWith('-win32-x64'));
    const base = meta['dist-tags'].latest;
    version = cands.find((v) => v === `${base}-win32-x64`) ?? cands.sort().pop() ?? '';
    if (!version) throw new Error('Pacote win32-x64 do Codex não encontrado no registro.');
  }
  return { url: meta.versions[version].dist.tarball, version };
}

/**
 * Baixa/atualiza a CLI em destDir/<id>. Fallback: copia de uma instalação local (fromPath).
 * Retorna mensagem de resultado.
 */
export async function prepareCli(id: CliId, destDir: string, opts: { fromPath?: string; log?: (m: string) => void } = {}): Promise<string> {
  const log = opts.log ?? (() => {});
  const target = join(destDir, id);
  const tmp = mkdtempSync(join(destDir, '.dl-'));
  try {
    if (id === 'gemini') {
      // agy.exe é um executável único (instalado em %LOCALAPPDATA%\\agy\\bin); não há pacote npm para baixar.
      const src = opts.fromPath;
      if (!src || !existsSync(src)) throw new Error('Antigravity CLI (agy.exe) não encontrada: instale-a no PC de preparo (comando agy) e rode de novo.');
      mkdirSync(target, { recursive: true });
      copyFileSync(src, join(target, 'agy.exe'));
      recordVersion(destDir, id, { version: PINNED_CLI_VERSIONS.gemini, source: src });
      return `gemini (agy) copiada de ${src} para ${target}`;
    }
    try {
      const { url, version } = await tarballUrl(SOURCES[id]);
      log(`Baixando ${SOURCES[id].pkg}@${version}`);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Download falhou (${res.status})`);
      const tgz = join(tmp, 'pkg.tgz');
      writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
      const x = join(tmp, 'x');
      mkdirSync(x);
      const sysTar = join(process.env.SystemRoot ?? 'C:\Windows', 'System32', 'tar.exe');
      const t = spawnSync(existsSync(sysTar) ? sysTar : 'tar', ['-xzf', tgz, '-C', x], { encoding: 'utf8', windowsHide: true });
      if (t.status !== 0) throw new Error(`tar falhou: ${t.stderr}`);
      rmSync(target, { recursive: true, force: true });
      mkdirSync(target, { recursive: true });
      const exe = findFile(x, [id === 'claude' ? 'claude.exe' : 'codex.exe']);
      if (!exe) throw new Error('Executável não encontrado no pacote baixado.');
      for (const f of readdirSync(dirname(exe))) {
        const p = join(dirname(exe), f);
        if (statSync(p).isFile()) copyFileSync(p, join(target, basename(p)));
      }
      recordVersion(destDir, id, { version, source: `npm:${SOURCES[id].pkg}@${version}` });
      return `${id} ${version} instalada em ${target}`;
    } catch (e) {
      if (!opts.fromPath) throw e;
      log(`Download indisponível (${(e as Error).message}); copiando da instalação local.`);
      mkdirSync(target, { recursive: true });
      const src = opts.fromPath;
      if (!existsSync(src)) throw new Error(`Instalação local não encontrada: ${src}`);
      for (const f of readdirSync(dirname(src))) {
        if (f.toLowerCase().endsWith('.exe')) copyFileSync(join(dirname(src), f), join(target, f));
      }
      recordVersion(destDir, id, { version: PINNED_CLI_VERSIONS[id], source: src });
      return `${id} copiada de ${src} para ${target}`;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
