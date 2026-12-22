import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, Server } from 'ssh2';
import { generateKeyPairSync } from 'node:crypto';
import { MeetingRepo, SCHEMA_VERSION } from '../src/core/meetings/repo';
import { DEFAULT_LIMITS, PROVIDER_IDS, type Checkpoint, type MeetingEvent, type Turn } from '../src/shared/types';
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
  it('migracao preguicosa de reuniao legada cria .bak, define schemaVersion 2, activeBranchId main e sintetiza checkpoints', () => {
    const base = join(tmp(), 'm');
    const id = 'legacy-1';
    const dir = join(base, id);
    mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    const legacyMeeting = {
      id,
      name: 'Legada',
      subject: 'Tema antigo',
      createdAt: now,
      updatedAt: now,
      state: 'Concluída',
      pinned: false,
      archived: false,
      participants: PROVIDER_IDS.map((p, i) => ({ provider: p, enabled: true, model: '', effort: '', label: `Participante ${String.fromCharCode(65 + i)}` })),
      limits: DEFAULT_LIMITS,
      permission: 'somente_leitura',
      reporter: '',
      workspaceRoot: '',
      cycleCount: 1,
      draft: '',
      closeReason: ''
    };
    const mFile = join(dir, 'meeting.json');
    const evFile = join(dir, 'events.jsonl');
    const originalMeetingRaw = JSON.stringify(legacyMeeting, null, 2);
    writeFileSync(mFile, originalMeetingRaw, 'utf8');
    const legacyEvents: MeetingEvent[] = [
      { id: 'ev-1', type: 'chair', cycle: 1, kind: 'pauta', text: 'Primeira pergunta', at: now, attachments: [] },
      { id: 'ev-2', type: 'chair', cycle: 2, kind: 'pauta', text: 'Segunda pergunta', at: now, attachments: [] }
    ];
    const originalEventsRaw = legacyEvents.map((e) => JSON.stringify(e)).join('\n') + '\n';
    writeFileSync(evFile, originalEventsRaw, 'utf8');

    const repo = new MeetingRepo(base, defaults);
    const migrated = repo.get(id);
    expect(migrated.schemaVersion).toBe(SCHEMA_VERSION);
    expect(migrated.activeBranchId).toBe('main');
    expect(migrated.branches?.[0].id).toBe('main');
    expect(existsSync(`${mFile}.bak`)).toBe(true);
    expect(existsSync(`${evFile}.bak`)).toBe(true);
    expect(readFileSync(`${mFile}.bak`, 'utf8')).toBe(originalMeetingRaw);
    expect(readFileSync(`${evFile}.bak`, 'utf8')).toBe(originalEventsRaw);

    const cps = repo.checkpoints(id);
    expect(cps).toHaveLength(2);
    expect(cps[0]).toMatchObject({ id: 'cp-ev-1', parentId: null, branchId: 'main', eventId: 'ev-1', userMsg: 'Primeira pergunta', status: 'done' });
    expect(cps[1]).toMatchObject({ id: 'cp-ev-2', parentId: 'cp-ev-1', branchId: 'main', eventId: 'ev-2', userMsg: 'Segunda pergunta', status: 'done' });
  });
  it('forkBranch preserva ramo anterior arquivado e zera providerSessionIds; switchBranch alterna sem perda', () => {
    const repo = new MeetingRepo(join(tmp(), 'm'), defaults);
    const m = repo.create({ name: 'Ramos', subject: '' });
    const now = new Date().toISOString();
    repo.appendEvent(m.id, { id: 'c1', type: 'chair', cycle: 1, kind: 'pauta', text: 'Pauta 1', at: now, attachments: [] });
    repo.appendEvent(m.id, { id: 'c2', type: 'chair', cycle: 2, kind: 'pauta', text: 'Pauta 2', at: now, attachments: [] });
    repo.createCheckpoint(m.id, {
      id: 'cp-c2',
      parentId: null,
      branchId: 'main',
      cycle: 2,
      eventId: 'c2',
      userMsg: 'Pauta 2',
      contextHash: 'abc',
      providerSessionIds: { claude: { sessionId: 'sess-claude-old' }, codex: { sessionId: 'sess-codex-old' } },
      actionIds: [],
      status: 'done'
    });

    const fork = repo.forkBranch(m.id, 'c2', 'Pauta 2 revisada');
    expect(fork.prevBranchId).toBe('main');
    expect(fork.branchId).not.toBe('main');

    const afterFork = repo.get(m.id);
    expect(afterFork.activeBranchId).toBe(fork.branchId);
    const mainBranch = afterFork.branches?.find((b) => b.id === 'main');
    expect(mainBranch?.archived).toBe(true);

    const newCp = repo.checkpoints(m.id).find((c) => c.branchId === fork.branchId);
    expect(newCp).toBeDefined();
    expect(newCp?.providerSessionIds).toEqual({});

    repo.appendEvent(m.id, { id: 'c2b', type: 'chair', cycle: 2, kind: 'pauta', text: 'Pauta 2 ramo B', at: now, attachments: [] });
    expect(repo.eventsForBranch(m.id, fork.branchId).map((e) => e.id)).toEqual(['c1', 'c2b']);
    expect(repo.eventsForBranch(m.id, 'main').map((e) => e.id)).toEqual(['c1', 'c2']);

    repo.switchBranch(m.id, 'main');
    expect(repo.activeBranchId(m.id)).toBe('main');
    expect(repo.eventsForBranch(m.id).map((e) => e.id)).toEqual(['c1', 'c2']);

    repo.switchBranch(m.id, fork.branchId);
    expect(repo.activeBranchId(m.id)).toBe(fork.branchId);
    expect(repo.eventsForBranch(m.id).map((e) => e.id)).toEqual(['c1', 'c2b']);
  });
  it('appendEventGuarded rejeita branchId, expectedStateVersion ou isExecutionValid invalidos e incrementa monotonicamente quando aceito', () => {
    const repo = new MeetingRepo(join(tmp(), 'm'), defaults);
    const m = repo.create({ name: 'Guarded', subject: '' });
    const now = new Date().toISOString();
    const baseVer = repo.stateVersion(m.id);

    const ev = (id: string): MeetingEvent => ({ id, type: 'chair', cycle: 1, kind: 'pauta', text: id, at: now, attachments: [] });

    const rBadBranch = repo.appendEventGuarded(m.id, ev('e-bad-b'), { branchId: 'outro-ramo' });
    expect(rBadBranch).toEqual({ accepted: false, stateVersion: baseVer });

    const rBadVer = repo.appendEventGuarded(m.id, ev('e-bad-v'), { expectedStateVersion: baseVer + 99 });
    expect(rBadVer).toEqual({ accepted: false, stateVersion: baseVer });

    const rInvalidExec = repo.appendEventGuarded(m.id, ev('e-bad-exec'), { isExecutionValid: () => false });
    expect(rInvalidExec).toEqual({ accepted: false, stateVersion: baseVer });

    expect(repo.events(m.id)).toHaveLength(0);

    const rOk1 = repo.appendEventGuarded(m.id, ev('e-ok-1'), { branchId: 'main', expectedStateVersion: baseVer, isExecutionValid: () => true });
    expect(rOk1).toEqual({ accepted: true, stateVersion: baseVer + 1 });

    const rOk2 = repo.appendEventGuarded(m.id, ev('e-ok-2'), { branchId: 'main', expectedStateVersion: baseVer + 1, isExecutionValid: () => true });
    expect(rOk2).toEqual({ accepted: true, stateVersion: baseVer + 2 });

    expect(repo.stateVersion(m.id)).toBe(baseVer + 2);
    expect(repo.events(m.id).map((e) => e.id)).toEqual(['e-ok-1', 'e-ok-2']);
  });
  it('recoverInterrupted rebaixa checkpoints em running/stopping para interrupted e turnos parciais para interrompido preservando texto', () => {
    const repo = new MeetingRepo(join(tmp(), 'm'), defaults);
    const m = repo.create({ name: 'Parcial', subject: '' });
    const now = new Date().toISOString();
    repo.createCheckpoint(m.id, {
      id: 'cp-run',
      parentId: null,
      branchId: 'main',
      cycle: 1,
      eventId: 'c1',
      userMsg: 'msg1',
      contextHash: '',
      providerSessionIds: {},
      actionIds: [],
      status: 'running'
    });
    repo.createCheckpoint(m.id, {
      id: 'cp-stop',
      parentId: 'cp-run',
      branchId: 'main',
      cycle: 2,
      eventId: 'c2',
      userMsg: 'msg2',
      contextHash: '',
      providerSessionIds: {},
      actionIds: [],
      status: 'stopping'
    });
    repo.createCheckpoint(m.id, {
      id: 'cp-done',
      parentId: 'cp-stop',
      branchId: 'main',
      cycle: 3,
      eventId: 'c3',
      userMsg: 'msg3',
      contextHash: '',
      providerSessionIds: {},
      actionIds: [],
      status: 'done'
    });
    const partialTurn: Turn = {
      id: 't-partial',
      type: 'turn',
      cycle: 1,
      round: 0,
      stage: 1,
      kind: 'chat',
      provider: 'claude',
      model: 'sonnet',
      label: 'Participante A',
      role: 'Resposta',
      status: 'ok',
      error: '',
      raw: 'Texto parcial preservado antes da queda',
      structured: null,
      parseWarning: '',
      startedAt: now,
      durationMs: 120,
      sentFiles: [],
      imageNotice: '',
      partial: true
    };
    repo.appendEvent(m.id, partialTurn);

    const fixed = repo.recoverInterrupted();
    expect(fixed).toContain(m.id);

    const cps: Checkpoint[] = repo.checkpoints(m.id);
    expect(cps.find((c) => c.id === 'cp-run')?.status).toBe('interrupted');
    expect(cps.find((c) => c.id === 'cp-stop')?.status).toBe('interrupted');
    expect(cps.find((c) => c.id === 'cp-done')?.status).toBe('done');

    const evs = repo.events(m.id);
    const recoveredTurn = evs.find((e) => e.id === 't-partial') as Turn;
    expect(recoveredTurn.status).toBe('interrompido');
    expect(recoveredTurn.raw).toBe('Texto parcial preservado antes da queda');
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
