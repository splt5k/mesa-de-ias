import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionManager } from '../src/core/actions/manager';
import { makeDiff } from '../src/core/actions/diff';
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
