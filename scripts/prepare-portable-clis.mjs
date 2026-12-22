// Baixa/atualiza as CLIs oficiais para runtime/clis/ (uso: npm run prepare:clis -- [claude] [codex] [gemini] [--dir <pasta>])
import { PINNED_CLI_VERSIONS, prepareCli } from '../src/core/providers/prepare.ts';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);
const di = argv.indexOf('--dir');
const dir = resolve(di >= 0 ? argv[di + 1] : 'runtime/clis');
const ids = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--dir');
const want = ids.length ? ids : ['claude', 'codex', 'gemini'];
mkdirSync(dir, { recursive: true });

const where = (n) => {
  const r = spawnSync('where', [n], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.toLowerCase().endsWith('.exe')) : [];
};
let code = 0;
for (const id of want) {
  try {
    const pinned = PINNED_CLI_VERSIONS[id] ?? 'latest-pinned';
    console.log(`[${id}] versao/pin: ${pinned}`);
    console.log(await prepareCli(id, dir, { fromPath: where(id === 'gemini' ? 'agy' : id)[0], log: (m) => console.log('  ' + m) }));
  } catch (e) {
    code = 1;
    console.error(`FALHA ${id}: ${e.message}`);
  }
}
process.exit(code);
