import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionManager } from '../src/core/actions/manager';
import { makeDiff } from '../src/core/actions/diff';
import {
  createGitSnapshot,
  isGitRepo,
  restoreGitFiles,
  sha256Buf,
  storePreImage,
  twoPhaseRollback
} from '../src/core/actions/rollback';
import type { AcaoProposta } from '../src/shared/types';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'mesa-a-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const A = (o: Partial<AcaoProposta>): AcaoProposta => ({ tipo: 'criar_arquivo', caminho: '', destino: '', conteudo: '', comando: '', url: '', acao_web: '', seletor: '', valor: '', justificativa: '', ...o });
const setup = (exec = {}) => {
  const ws = tmp(); const md = tmp();
  return { ws, md, m: new ActionManager(md, 'm1', () => ws, exec) };
};

describe('fila de ações autorizadas', () => {
  it('diff linha a linha', () => {
    const d = makeDiff('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(d.filter((x) => x.op === '-').map((x) => x.text)).toEqual(['b']);
    expect(d.filter((x) => x.op === '+').map((x) => x.text)).toEqual(['B', 'd']);
  });
  it('nada executa sem aprovação; editar gera preview com diff, backup e rollback', async () => {
    const { ws, m } = setup();
    writeFileSync(join(ws, 'a.txt'), 'linha1\nlinha2\n');
    const rec = m.propose(1, 'Participante A · Claude', A({ tipo: 'editar_arquivo', caminho: 'a.txt', conteudo: 'linha1\nNOVA\n' }));
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('linha1\nlinha2\n'); // não executou
    expect(rec.preview.lines.some((l) => l.op === '+' && l.text === 'NOVA')).toBe(true);
    const done = await m.approve(rec.id);
    expect(done.status).toBe('executada');
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('linha1\nNOVA\n');
    expect(existsSync(join(m['backupsDir'], done.backupRel))).toBe(true);
    await m.rollback(rec.id);
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('linha1\nlinha2\n');
    expect(m.list()[0].status).toBe('desfeita');
  });
  it('criar/mover/remover com backup e desfazer; recusa desfazer se o arquivo mudou depois', async () => {
    const { ws, m } = setup();
    const c = await m.approve(m.propose(1, 'P', A({ tipo: 'criar_arquivo', caminho: 'novo/x.txt', conteudo: 'oi' })).id);
    expect(c.status).toBe('executada');
    const mv = await m.approve(m.propose(1, 'P', A({ tipo: 'mover_arquivo', caminho: 'novo/x.txt', destino: 'y.txt' })).id);
    expect(existsSync(join(ws, 'y.txt'))).toBe(true);
    await m.rollback(mv.id);
    expect(existsSync(join(ws, 'novo', 'x.txt'))).toBe(true);
    const rm = await m.approve(m.propose(1, 'P', A({ tipo: 'remover_arquivo', caminho: 'novo/x.txt' })).id);
    expect(existsSync(join(ws, 'novo', 'x.txt'))).toBe(false);
    await m.rollback(rm.id);
    expect(readFileSync(join(ws, 'novo', 'x.txt'), 'utf8')).toBe('oi');
    writeFileSync(join(ws, 'novo', 'x.txt'), 'alterado depois');
    await expect(m.rollback(c.id)).rejects.toThrow(/alterado/);
    expect(readFileSync(join(ws, 'novo', 'x.txt'), 'utf8')).toBe('alterado depois');
  });
  it('propostas idênticas pendentes são deduplicadas', () => {
    const { m } = setup();
    const a = m.propose(1, 'P1', A({ tipo: 'criar_arquivo', caminho: 'd.txt', conteudo: 'x' }));
    const b = m.propose(1, 'P2', A({ tipo: 'criar_arquivo', caminho: 'd.txt', conteudo: 'x', justificativa: 'outra justificativa' }));
    expect(b.id).toBe(a.id);
    expect(m.list()).toHaveLength(1);
  });
  it('rejeitar não executa; path traversal é recusado e registrado como falha', async () => {
    const { ws, m } = setup();
    const r = m.propose(1, 'P', A({ tipo: 'criar_arquivo', caminho: 'z.txt', conteudo: 'x' }));
    m.reject(r.id);
    expect(existsSync(join(ws, 'z.txt'))).toBe(false);
    const evil = m.propose(1, 'P', A({ tipo: 'criar_arquivo', caminho: '../fora.txt', conteudo: 'x' }));
    expect(evil.preview.warning).toMatch(/fora do workspace/);
    const res = await m.approve(evil.id);
    expect(res.status).toBe('falhou');
    expect(existsSync(join(ws, '..', 'fora.txt'))).toBe(false);
  });
  it('lock anti-colisão: ações aprovadas em paralelo executam em série (fila única)', async () => {
    const order: string[] = [];
    const { m } = setup({ ssh: async (c: string) => { order.push('ini ' + c); await new Promise((r) => setTimeout(r, 40)); order.push('fim ' + c); return 'ok'; }, sshHost: () => 'h' });
    const a = m.propose(1, 'P', A({ tipo: 'executar_ssh', comando: 'one' }));
    const b = m.propose(1, 'P', A({ tipo: 'executar_ssh', comando: 'two' }));
    await Promise.all([m.approve(a.id), m.approve(b.id)]);
    expect(order).toEqual(['ini one', 'fim one', 'ini two', 'fim two']);
  });
  it('edição pelo Presidente antes de executar e log imutável encadeado', async () => {
    const { ws, m } = setup({ ssh: async (c: string) => `executou ${c}`, sshHost: () => 'srv' });
    const r = m.propose(1, 'Participante B', A({ tipo: 'executar_ssh', comando: 'rm -rf /' }));
    const done = await m.approve(r.id, { comando: 'ls -la' });
    expect(done.editedByChair).toBe(true);
    expect(done.output).toContain('executou ls -la');
    const log = m.log();
    expect(log.map((l) => l.event)).toEqual(['proposta', 'editada', 'aprovada', 'executada']);
    expect(m.verifyLog()).toBe(true);
    // adulteração é detectada
    const f = join(m['meetingDir'], 'changelog.jsonl');
    writeFileSync(f, readFileSync(f, 'utf8').replace('Participante B', 'Outro'));
    expect(m.verifyLog()).toBe(false);
    void ws;
  });
  it('SSH sem sessão falha de forma controlada; segredos são redigidos no log', async () => {
    const { m } = setup();
    const r = await m.approve(m.propose(1, 'P', A({ tipo: 'executar_ssh', comando: 'ls' })).id);
    expect(r.status).toBe('falhou');
    const s = setup({ ssh: async () => 'password: "abc12345" Bearer abcdefghijklmnop1234567', sshHost: () => 'h' });
    const rr = await s.m.approve(s.m.propose(1, 'P', A({ tipo: 'executar_ssh', comando: 'env' })).id);
    expect(rr.output).not.toContain('abc12345');
  });
});

describe('rollback git seletivo e fallback SHA-256 (PRD)', () => {
  it('rollback git seletivo restaura apenas o arquivo selecionado', () => {
    const repo = tmp();
    expect(isGitRepo(repo)).toBe(false);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, windowsHide: true, encoding: 'utf8' });
    git('init');
    git('config', 'core.autocrlf', 'false');
    git('config', 'user.email', 'teste@exemplo.local');
    git('config', 'user.name', 'Teste');
    writeFileSync(join(repo, 'a.txt'), 'a-inicial\n');
    writeFileSync(join(repo, 'b.txt'), 'b-inicial\n');
    git('add', 'a.txt', 'b.txt');
    git('commit', '-m', 'commit inicial');

    expect(isGitRepo(repo)).toBe(true);
    const snap = createGitSnapshot(repo);
    expect(snap).toMatch(/^[0-9a-f]{40,64}$/i);

    writeFileSync(join(repo, 'a.txt'), 'a-editado\n');
    writeFileSync(join(repo, 'b.txt'), 'b-editado\n');

    const res = restoreGitFiles(repo, snap!, ['a.txt']);
    expect(res.ok).toBe(true);
    expect(res.method).toBe('git');
    expect(res.reverted).toEqual(['a.txt']);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a-inicial\n');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('b-editado\n');
  });

  it('deduplica pre-imagem em objects/<sha> para arquivos de conteudo identico', async () => {
    const { ws, md, m } = setup();
    const content = 'conteudo-duplicado-para-teste\n';
    writeFileSync(join(ws, 'f1.txt'), content);
    writeFileSync(join(ws, 'f2.txt'), content);
    const a1 = await m.approve(m.propose(1, 'P', A({ tipo: 'editar_arquivo', caminho: 'f1.txt', conteudo: 'novo1' })).id);
    const a2 = await m.approve(m.propose(1, 'P', A({ tipo: 'editar_arquivo', caminho: 'f2.txt', conteudo: 'novo2' })).id);
    const expectedSha = sha256Buf(Buffer.from(content, 'utf8'));
    expect(a1.preImageSha).toBe(expectedSha);
    expect(a2.preImageSha).toBe(expectedSha);
    const objs = readdirSync(join(md, 'objects'));
    expect(objs).toEqual([expectedSha]);
  });

  it('rollbackBatch detecta divergencia com baseContent/currentContent sem corromper outros arquivos do lote', async () => {
    const { ws, m } = setup();
    writeFileSync(join(ws, 'um.txt'), 'um-base');
    writeFileSync(join(ws, 'dois.txt'), 'dois-base');
    const a1 = await m.approve(m.propose(1, 'P', A({ tipo: 'editar_arquivo', caminho: 'um.txt', conteudo: 'um-pos' })).id);
    const a2 = await m.approve(m.propose(1, 'P', A({ tipo: 'editar_arquivo', caminho: 'dois.txt', conteudo: 'dois-pos' })).id);

    writeFileSync(join(ws, 'dois.txt'), 'dois-externo');

    const res = await m.rollbackBatch([a1.id, a2.id]);
    expect(res.ok).toBe(false);
    expect(res.reverted).toEqual([]);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]).toMatchObject({
      actionId: a2.id,
      path: 'dois.txt',
      reason: 'diverged',
      baseContent: 'dois-base',
      currentContent: 'dois-externo'
    });
    // outro arquivo do lote nao deve ter sido revertido/corrompido
    expect(readFileSync(join(ws, 'um.txt'), 'utf8')).toBe('um-pos');
    expect(readFileSync(join(ws, 'dois.txt'), 'utf8')).toBe('dois-externo');
  });

  it('twoPhaseRollback com forceTestLockPaths retorna conflicts locked sem corrupcao parcial', async () => {
    const ws = tmp();
    const md = tmp();
    const objectsDir = join(md, 'objects');
    const journalFile = join(md, 'rollback-journal.json');
    const f1 = join(ws, 'ok.txt');
    const f2 = join(ws, 'travado.txt');
    writeFileSync(f1, 'ok-base');
    writeFileSync(f2, 'travado-base');
    const pre1 = storePreImage(objectsDir, f1);
    const pre2 = storePreImage(objectsDir, f2);
    writeFileSync(f1, 'ok-pos');
    writeFileSync(f2, 'travado-pos');

    const res = await twoPhaseRollback({
      workspaceRoot: ws,
      objectsDir,
      journalFile,
      forceTestLockPaths: new Set(['travado.txt']),
      items: [
        { actionId: 'a1', relPath: 'ok.txt', preImageSha: pre1.sha, postApplyHash: sha256Buf(Buffer.from('ok-pos')) },
        { actionId: 'a2', relPath: 'travado.txt', preImageSha: pre2.sha, postApplyHash: sha256Buf(Buffer.from('travado-pos')) }
      ]
    });
    expect(res.ok).toBe(false);
    expect(res.reverted).toEqual([]);
    expect(res.conflicts).toEqual([{ actionId: 'a2', path: 'travado.txt', reason: 'locked' }]);
    expect(readFileSync(f1, 'utf8')).toBe('ok-pos');
    expect(readFileSync(f2, 'utf8')).toBe('travado-pos');
  });

  it('arquivos > 5 MB e binarios guardam apenas hash (snapshotSkippedReason) sem copiar para objects/', async () => {
    const { ws, md, m } = setup();
    const bigBuf = Buffer.alloc(5 * 1024 * 1024 + 1, 'x');
    const binBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a]);
    writeFileSync(join(ws, 'grande.txt'), bigBuf);
    writeFileSync(join(ws, 'img.bin'), binBuf);

    const aBig = await m.approve(m.propose(1, 'P', A({ tipo: 'editar_arquivo', caminho: 'grande.txt', conteudo: 'menor' })).id);
    const aBin = await m.approve(m.propose(1, 'P', A({ tipo: 'remover_arquivo', caminho: 'img.bin' })).id);

    expect(aBig.preHash).toBe(sha256Buf(bigBuf));
    expect(aBig.preImageSha).toBeUndefined();
    expect(aBig.snapshotSkippedReason).toMatch(/5 MB/i);

    expect(aBin.preHash).toBe(sha256Buf(binBuf));
    expect(aBin.preImageSha).toBeUndefined();
    expect(aBin.snapshotSkippedReason).toMatch(/binario/i);

    const objectsDir = join(md, 'objects');
    expect(existsSync(objectsDir) ? readdirSync(objectsDir) : []).toEqual([]);
  });

  it('gcPreImages remove apenas objetos nao-referenciados respeitando retencao e preserva referenciados', () => {
    const { md, m } = setup();
    const objectsDir = join(md, 'objects');
    mkdirSync(objectsDir, { recursive: true });
    const nowMs = Date.now();
    const oldDate = new Date(nowMs - 40 * 24 * 60 * 60 * 1000);
    const recentDate = new Date(nowMs - 2 * 24 * 60 * 60 * 1000);

    const refSha = '1'.repeat(64);
    const oldUnrefSha = '2'.repeat(64);
    const recentUnrefSha = '3'.repeat(64);

    writeFileSync(join(objectsDir, refSha), 'a'.repeat(100));
    writeFileSync(join(objectsDir, oldUnrefSha), 'b'.repeat(100));
    writeFileSync(join(objectsDir, recentUnrefSha), 'c'.repeat(100));
    utimesSync(join(objectsDir, refSha), oldDate, oldDate);
    utimesSync(join(objectsDir, oldUnrefSha), oldDate, oldDate);
    utimesSync(join(objectsDir, recentUnrefSha), recentDate, recentDate);

    const resAge = m.gcPreImages(new Set([refSha]), { maxAgeDays: 30, maxBytes: 10_000, nowMs });
    expect(resAge).toEqual({ removed: 1, freedBytes: 100 });
    expect(existsSync(join(objectsDir, refSha))).toBe(true);
    expect(existsSync(join(objectsDir, oldUnrefSha))).toBe(false);
    expect(existsSync(join(objectsDir, recentUnrefSha))).toBe(true);

    // mesmo sob pressao de maxBytes, objeto referenciado nunca e apagado
    const resSize = m.gcPreImages(new Set([refSha]), { maxAgeDays: 30, maxBytes: 50, nowMs });
    expect(resSize).toEqual({ removed: 1, freedBytes: 100 });
    expect(existsSync(join(objectsDir, refSha))).toBe(true);
    expect(existsSync(join(objectsDir, recentUnrefSha))).toBe(false);
  });

  it('acoes SSH gravam reversible: false e suggestedInverseCommand', async () => {
    const { m } = setup({ ssh: async () => 'ok', sshHost: () => 'srv-prod' });
    const rec = await m.approve(m.propose(1, 'P', A({ tipo: 'executar_ssh', comando: 'systemctl start nginx' })).id);
    expect(rec.status).toBe('executada');
    expect(rec.reversible).toBe(false);
    expect(rec.suggestedInverseCommand).toBe('systemctl stop nginx');
  });
});
