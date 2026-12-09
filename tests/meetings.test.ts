import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, Server } from 'ssh2';
import { generateKeyPairSync } from 'node:crypto';
import { MeetingRepo } from '../src/core/meetings/repo';
import { DEFAULT_LIMITS, PROVIDER_IDS, type Turn } from '../src/shared/types';
import { SshSession } from '../src/core/resources/ssh';
import { buildReport, reportToMarkdown } from '../src/core/debate/report';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'mesa-m-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const defaults = { limits: DEFAULT_LIMITS, participants: () => PROVIDER_IDS.map((p) => ({ provider: p, enabled: true, model: '', effort: '' as const })) };

describe('reuniões independentes e portabilidade', () => {
  it('CRUD, independência de participantes, duplicar e excluir', () => {
    const repo = new MeetingRepo(join(tmp(), 'm'), defaults);
    const a = repo.create({ name: 'A', subject: 's' });
    const b = repo.create({ name: 'B', subject: '' });
    repo.update(a.id, { participants: a.participants.map((p) => (p.provider === 'claude' ? { ...p, enabled: false, model: 'opus' } : p)), pinned: true });
    expect(repo.get(b.id).participants.find((p) => p.provider === 'claude')!.enabled).toBe(true);
    const dup = repo.create({ name: 'A (cópia)', subject: '', copyFrom: a.id });
    expect(dup.participants.find((p) => p.provider === 'claude')).toMatchObject({ enabled: false, model: 'opus' });
    expect(dup.participants.map((p) => p.label).sort()).toEqual(['Participante A', 'Participante B', 'Participante C']);
    expect(repo.list()[0].id).toBe(a.id); // fixada primeiro
    repo.delete(b.id);
    expect(repo.list().map((x) => x.id)).not.toContain(b.id);
    // rótulo anônimo é imutável
    const lbl = repo.get(a.id).participants[0].label;
    repo.update(a.id, { participants: repo.get(a.id).participants.map((p, i) => (i === 0 ? { ...p, label: 'Participante Z' } : p)) });
    expect(repo.get(a.id).participants[0].label).toBe(lbl);
    expect(() => repo.meetingDir('../x')).toThrow();
  });
  it('mover a pasta para outro local preserva histórico, anexos e snapshots (inclusive offline)', () => {
    const src = tmp();
    const repo = new MeetingRepo(join(src, 'meetings'), defaults);
    const m = repo.create({ name: 'Viajante', subject: '' });
    const f = join(tmp(), 'nota.md');
    writeFileSync(f, 'conteúdo importante');
    const it = repo.context(m.id).addFile(f, { cycle: 1 });
    repo.appendEvent(m.id, { id: '1', type: 'chair', cycle: 1, kind: 'pauta', text: 'oi', at: new Date().toISOString(), attachments: [] });
    rmSync(f);
    const dest = join(tmp(), 'outro-pendrive');
    cpSync(src, dest, { recursive: true });
    rmSync(src, { recursive: true, force: true });
    const repo2 = new MeetingRepo(join(dest, 'meetings'), defaults);
    expect(repo2.get(m.id).name).toBe('Viajante');
    expect(repo2.events(m.id)).toHaveLength(1);
    expect(repo2.context(m.id).readText(it.id)).toBe('conteúdo importante');
  });
  it('reunião interrompida pelo fechamento do app é recuperada sem perder dados', () => {
    const repo = new MeetingRepo(join(tmp(), 'm'), defaults);
    const m = repo.create({ name: 'X', subject: '' });
    repo.update(m.id, { state: 'Em andamento' });
    expect(repo.recoverInterrupted()).toEqual([m.id]);
    expect(repo.get(m.id).state).toBe('Encerrada com falha parcial');
  });
});

describe('relatório markdown', () => {
  it('inclui quadro auditável e rótulo da síntese narrativa', () => {
    const repo = new MeetingRepo(join(tmp(), 'm'), defaults);
    const m = repo.create({ name: 'R', subject: 'S' });
    const rep = buildReport({ meeting: m, cycle: 1, turns: [] as Turn[], cause: 'manual', causeDetail: 'Encerrado manualmente pelo Presidente da Mesa.', rounds: 0, individualMode: false });
    const md = reportToMarkdown(m, rep, { by: 'Claude / sonnet', text: 'texto' });
    expect(md).toContain('Encerramento manual');
    expect(md).toContain('Síntese narrativa gerada por Claude / sonnet — confira o quadro auditável');
  });
});

describe('SSH compartilhado (servidor ssh2 em processo)', () => {
  it('conecta, devolve saída ao buffer, executa comando aprovado e não guarda credenciais', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } });
    const server = new Server({ hostKeys: [privateKey] }, (client) => {
      client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.password === 'pw-teste' ? ctx.accept() : ctx.reject()));
      client.on('ready', () => {
        client.on('session', (accept) => {
          const s = accept();
          s.on('pty', (a) => a && a());
          s.on('shell', (a) => { const st = a(); st.write('bem-vindo\r\n'); });
          s.on('exec', (a, _r, info) => { const st = a(); st.write(`saida de ${info.command}\n`); st.exit(0); st.end(); });
        });
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const seen: string[] = [];
    const s = new SshSession((t) => seen.push(t), () => {});
    await expect(s.connect({ host: '127.0.0.1', port, username: 'u', password: 'errada' })).rejects.toThrow();
    await s.connect({ host: '127.0.0.1', port, username: 'u', password: 'pw-teste' });
    expect(s.status()).toMatchObject({ connected: true, host: '127.0.0.1', username: 'u' });
    await new Promise((r) => setTimeout(r, 200));
    expect(s.buffer()).toContain('bem-vindo');
    const out = await s.exec('uname -a');
    expect(out).toContain('saida de uname -a');
    expect(Object.keys(s).join(',')).not.toMatch(/pass|cred|secret/i);
    expect(Object.values(s).filter((v) => typeof v === 'string')).not.toContain('pw-teste');
    s.disconnect();
    expect(s.status().connected).toBe(false);
    server.close();
    void Client;
  });
});
