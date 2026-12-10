import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthService } from '../src/core/auth/auth';
import { buildPaths, resolvePortablePaths } from '../src/core/storage/paths';
import { appendJsonl, readJson, readJsonl, writeJsonAtomic } from '../src/core/storage/atomic';
import { redact } from '../src/core/logging/redact';
import { classify, scanFolder } from '../src/core/context/scanner';
import { buildContext, ContextStore } from '../src/core/context/store';
import { resolveInside } from '../src/core/resources/workspace';
import { DEFAULT_LIMITS } from '../src/shared/types';
import { extractJson, parseStructured, schemaFor, validate } from '../src/core/debate/schemas';
import { evaluateRound, isEmptyAgreement, similarity } from '../src/core/debate/convergence';
import { assignLabels } from '../src/core/debate/anonymize';
import { addressToUrl, buildWebScript, validateWebUrl } from '../src/core/resources/webActions';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'mesa-c-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe('portable / storage', () => {
  it('usa PORTABLE_EXECUTABLE_DIR e cria a estrutura ao lado do exe', () => {
    const root = tmp();
    const p = resolvePortablePaths({ env: { PORTABLE_EXECUTABLE_DIR: root }, devRoot: 'x' });
    expect(p.root).toBe(root);
    expect(p.fallback).toBe(false);
    for (const d of [p.meetingsDir, p.sessionsDir, p.appStateDir, p.cliDir]) expect(existsSync(d)).toBe(true);
  });
  it('cai para APPDATA\\MesaDeIAs quando o diretório não é gravável', () => {
    const appData = tmp();
    const bad = join(tmp(), 'arquivo-no-lugar-de-pasta');
    writeFileSync(bad, 'x');
    const p = resolvePortablePaths({ env: { PORTABLE_EXECUTABLE_DIR: join(bad, 'sub') }, devRoot: 'x', appData });
    expect(p.fallback).toBe(true);
    expect(p.root).toBe(join(appData, 'MesaDeIAs'));
  });
  it('JSON atômico não deixa temporários e tolera linha truncada no jsonl', () => {
    const d = tmp();
    writeJsonAtomic(join(d, 'a.json'), { a: 1 });
    expect(readJson(join(d, 'a.json'), null)).toEqual({ a: 1 });
    expect(readdirSync(d).filter((f) => f.endsWith('.tmp'))).toHaveLength(0);
    appendJsonl(join(d, 'e.jsonl'), { n: 1 });
    writeFileSync(join(d, 'e.jsonl'), readFileSync(join(d, 'e.jsonl'), 'utf8') + '{"n":2,"trunc');
    expect(readJsonl(join(d, 'e.jsonl'))).toEqual([{ n: 1 }]);
  });
  it('redige segredos', () => {
    const t = redact('Authorization: Bearer abcdefghijklmnop12345 e "password": "hunter22" sk-abcdefghijklmnop1234');
    expect(t).not.toContain('abcdefghijklmnop12345');
    expect(t).not.toContain('hunter22');
    expect(t).not.toContain('sk-abcdefghijklmnop1234');
  });
});

describe('autenticação local e cofre', () => {
  const mk = () => {
    const root = tmp();
    const p = buildPaths(root, false);
    mkdirSync(p.sessionsDir, { recursive: true });
    return { p, auth: new AuthService(p.configFile, p.sessionsDir, p.sessionRuntimeDir) };
  };
  it('config.json só guarda hash scrypt; senha correta desbloqueia, errada não', () => {
    const { p, auth } = mk();
    expect(auth.isFirstRun()).toBe(true);
    auth.setup('Maria', 'segredo123');
    const raw = readFileSync(p.configFile, 'utf8');
    expect(raw).not.toContain('segredo123');
    expect(JSON.parse(raw).passHash).toMatch(/^[0-9a-f]{128}$/);
    auth.lock();
    expect(auth.unlock('errada')).toBe(false);
    expect(auth.unlock('segredo123')).toBe(true);
  });
  it('cofre fica criptografado em repouso, runtime é apagado ao bloquear e restaurado ao desbloquear', () => {
    const { p, auth } = mk();
    auth.setup('Maria', 'segredo123');
    mkdirSync(join(p.sessionRuntimeDir, 'claude'), { recursive: true });
    writeFileSync(join(p.sessionRuntimeDir, 'claude', '.credentials.json'), '{"token":"TOKEN-SECRETO-XYZ"}');
    auth.lock();
    expect(existsSync(p.sessionRuntimeDir)).toBe(false);
    const vault = readFileSync(join(p.sessionsDir, 'vault.enc'));
    expect(vault.includes(Buffer.from('TOKEN-SECRETO-XYZ'))).toBe(false);
    expect(vault.includes(Buffer.from('credentials'))).toBe(false);
    auth.unlock('segredo123');
    expect(readFileSync(join(p.sessionRuntimeDir, 'claude', '.credentials.json'), 'utf8')).toContain('TOKEN-SECRETO-XYZ');
  });
  it('cofre não guarda caches/conversas do agy, mas mantém o restante da sessão', () => {
    const { p, auth } = mk();
    auth.setup('Maria', 'segredo123');
    const cli = join(p.sessionRuntimeDir, 'gemini', '.gemini', 'antigravity-cli');
    mkdirSync(join(cli, 'conversations'), { recursive: true });
    mkdirSync(join(cli, 'bin'), { recursive: true });
    writeFileSync(join(cli, 'conversations', 'c1.pb'), 'x');
    writeFileSync(join(cli, 'bin', 'agy-update.exe'), 'y');
    writeFileSync(join(cli, 'token.json'), '{"t":1}');
    auth.lock();
    auth.unlock('segredo123');
    expect(existsSync(join(cli, 'token.json'))).toBe(true);
    expect(existsSync(join(cli, 'conversations'))).toBe(false);
    expect(existsSync(join(cli, 'bin'))).toBe(false);
  });
  it('cofre ignora AppData/INetCache que o Windows cria no perfil isolado', () => {
    const { p, auth } = mk();
    auth.setup('Maria', 'segredo123');
    const g = join(p.sessionRuntimeDir, 'gemini');
    mkdirSync(join(g, 'AppData', 'Local', 'Microsoft', 'Windows', 'INetCache', 'Content.IE5'), { recursive: true });
    writeFileSync(join(g, 'AppData', 'Local', 'lixo.bin'), 'z');
    mkdirSync(join(g, '.gemini', 'antigravity-cli'), { recursive: true });
    writeFileSync(join(g, '.gemini', 'antigravity-cli', 'token.json'), '{"t":1}');
    auth.lock();
    auth.unlock('segredo123');
    expect(existsSync(join(g, '.gemini', 'antigravity-cli', 'token.json'))).toBe(true);
    expect(existsSync(join(g, 'AppData'))).toBe(false);
  });
  it('vault adulterado é rejeitado (GCM) e resíduo de fechamento abrupto é limpo', () => {
    const { p, auth } = mk();
    auth.setup('M', 'segredo123');
    mkdirSync(p.sessionRuntimeDir, { recursive: true });
    writeFileSync(join(p.sessionRuntimeDir, 'x'), 'y');
    auth.lock();
    const f = join(p.sessionsDir, 'vault.enc');
    const b = readFileSync(f);
    b[b.length - 3] ^= 0xff;
    writeFileSync(f, b);
    expect(() => auth.unlock('segredo123')).toThrow();
    mkdirSync(p.sessionRuntimeDir, { recursive: true });
    const fresh = new AuthService(p.configFile, p.sessionsDir, p.sessionRuntimeDir);
    expect(fresh.cleanupStaleRuntime()).toBe(true);
    expect(existsSync(p.sessionRuntimeDir)).toBe(false);
  });
  it('troca de senha re-criptografa o cofre; reset local apaga hash e cofre mas mantém reuniões', () => {
    const { p, auth } = mk();
    auth.setup('M', 'segredo123');
    mkdirSync(p.sessionRuntimeDir, { recursive: true });
    writeFileSync(join(p.sessionRuntimeDir, 'k'), 'valor');
    expect(() => auth.updateProfile('errada', { newPassword: 'novasenha1' })).toThrow();
    auth.updateProfile('segredo123', { newPassword: 'novasenha1' });
    auth.lock();
    expect(auth.unlock('segredo123')).toBe(false);
    expect(auth.unlock('novasenha1')).toBe(true);
    expect(readFileSync(join(p.sessionRuntimeDir, 'k'), 'utf8')).toBe('valor');
    mkdirSync(join(p.meetingsDir, 'm1'), { recursive: true });
    writeFileSync(join(p.meetingsDir, 'm1', 'meeting.json'), '{}');
    auth.resetLocalAccess();
    expect(existsSync(p.configFile)).toBe(false);
    expect(existsSync(join(p.sessionsDir, 'vault.enc'))).toBe(false);
    expect(existsSync(join(p.meetingsDir, 'm1', 'meeting.json'))).toBe(true);
  });
  it('rejeita senha curta', () => {
    const { auth } = mk();
    expect(() => auth.setup('M', '123')).toThrow();
  });
});

describe('contexto: filtros, snapshots e manifesto', () => {
  it('classifica formatos e ignora diretórios de ruído', () => {
    expect(classify('a.ts')).toBe('texto');
    expect(classify('.env.example')).toBe('texto');
    expect(classify('x.png')).toBe('imagem');
    expect(classify('d.pdf')).toBe('nao_suportado');
    const r = tmp();
    for (const d of ['src', 'node_modules/x', '.git', 'dist']) mkdirSync(join(r, d), { recursive: true });
    writeFileSync(join(r, 'src', 'a.ts'), 'x');
    writeFileSync(join(r, 'node_modules', 'x', 'b.js'), 'x');
    writeFileSync(join(r, 'doc.pdf'), 'x');
    writeFileSync(join(r, 'big.txt'), 'x'.repeat(3000));
    const s = scanFolder(r, { maxFileKb: 1 });
    expect(s.entries.map((e) => e.relPath)).toEqual(['big.txt', 'doc.pdf', 'src/a.ts']);
    expect(s.entries.find((e) => e.name === 'doc.pdf')!.note).toMatch(/não suportado no MVP/);
    expect(s.entries.find((e) => e.name === 'big.txt')!.tooLarge).toBe(true);
    expect(s.skippedDirs).toEqual(expect.arrayContaining(['node_modules', '.git', 'dist']));
  });
  it('snapshot no pendrive, orçamento/truncamento, deltas e aviso de imagem', () => {
    const base = tmp();
    const src = tmp();
    writeFileSync(join(src, 'a.md'), 'A'.repeat(500));
    writeFileSync(join(src, 'b.md'), 'B'.repeat(5000));
    writeFileSync(join(src, 'x.pdf'), '%PDF');
    const st = new ContextStore(base, () => DEFAULT_LIMITS);
    const a = st.addFile(join(src, 'a.md'), { cycle: 1 });
    st.addFile(join(src, 'b.md'), { cycle: 1 });
    const pdf = st.addFile(join(src, 'x.pdf'), { cycle: 1 });
    st.addPasted('imagem', 'print', Buffer.from('png').toString('base64'), 'image/png', 1);
    rmSync(src, { recursive: true, force: true }); // caminho original some: snapshot continua
    expect(st.readText(a.id)).toBe('A'.repeat(500));
    expect(pdf.supported).toBe(false);
    expect(() => st.setIncluded(pdf.id, true)).toThrow();
    const first = buildContext(st, { budgetChars: 1000, supportsImages: false, delivered: new Set(), first: true });
    expect(first.sentFiles.find((f) => f.name === 'a.md')!.status).toBe('enviado');
    expect(first.sentFiles.find((f) => f.name === 'b.md')!.status).toBe('truncado');
    expect(first.sentFiles.find((f) => f.name === 'x.pdf')!.note).toMatch(/não suportado no MVP/);
    expect(first.imageNotice).toBe('Imagem não enviada: provedor/CLI não suporta neste modo');
    expect(first.text).toContain('TRUNCADO');
    const withImg = buildContext(st, { budgetChars: 100000, supportsImages: true, delivered: new Set(), first: true });
    expect(withImg.images).toHaveLength(1);
    const later = buildContext(st, { budgetChars: 100000, supportsImages: true, delivered: new Set(st.list().map((i) => i.id)), first: false });
    expect(later.text).toMatch(/Contexto já entregue/);
    expect(later.text).not.toContain('AAAA');
  });
  it('limite de anexos por reunião', () => {
    const base = tmp();
    const f = join(tmp(), 'g.txt');
    writeFileSync(f, 'x'.repeat(2048));
    const st = new ContextStore(base, () => ({ ...DEFAULT_LIMITS, attachmentsMaxMb: 0.001 }));
    expect(() => st.addFile(f, { cycle: 1 })).toThrow(/Limite de anexos/);
  });
  it('workspace: bloqueia ../, caminho absoluto externo e symlink de escape', () => {
    const root = tmp();
    const out = tmp();
    mkdirSync(join(root, 'sub'));
    expect(resolveInside(root, 'sub/a.txt')).toBe(join(root, 'sub', 'a.txt'));
    expect(() => resolveInside(root, '../x')).toThrow(/fora do workspace/);
    expect(() => resolveInside(root, join(out, 'y'))).toThrow(/fora do workspace/);
    try {
      symlinkSync(out, join(root, 'link'), 'junction');
      expect(() => resolveInside(root, 'link/z.txt')).toThrow(/escapa/);
    } catch (e) { if (!/EPERM/.test(String(e))) throw e; }
  });
});

describe('schemas, parser e convergência', () => {
  it('extrai JSON de cercas e texto, valida e normaliza ids', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Segue: {"a":{"b":"}"}} fim')).toEqual({ a: { b: '}' } });
    expect(extractJson('sem json')).toBeNull();
    const ok = parseStructured('analise', JSON.stringify({ interpretacao: 'i', proposta: 'p', argumentos: [{ id: 'zz', tipo: 'fato', texto: 't' }, { id: 'q', tipo: 'invalido', texto: 'u' }] }), 'B');
    expect(ok.structured && (ok.structured as { argumentos: { id: string; tipo: string }[] }).argumentos.map((a) => a.id + a.tipo)).toEqual(['B1fato', 'B2opiniao']);
    expect(validate('revisao', { posicao_final: 'x' })).toContain('Campo obrigatório ausente: mudou_de_opiniao');
    expect(parseStructured('debate', '{"interacoes":"não é lista","trouxe_argumento_novo":true}', 'A').structured).toBeNull();
  });
  it('schemas nativos seguem o modo estrito (todos required, sem props extras)', () => {
    for (const k of ['analise', 'debate', 'advogado', 'revisao'] as const)
      for (const a of [false, true]) {
        const s = schemaFor(k, a) as { properties: object; required: string[]; additionalProperties: boolean };
        expect(s.additionalProperties).toBe(false);
        expect(s.required.sort()).toEqual(Object.keys(s.properties).sort());
      }
  });
  it('similaridade, concordância vazia e avaliação de rodada', () => {
    expect(similarity('a arquitetura deve usar json atomico', 'a arquitetura deve usar json atomico')).toBe(1);
    expect(similarity('abc def ghi', 'xyz uvw rst')).toBe(0);
    expect(isEmptyAgreement('Concordo.')).toBe(true);
    expect(isEmptyAgreement('Discordo porque o rename em FAT32 não é atômico em quedas de energia')).toBe(false);
    const mkT = (novo: boolean, riscos: string[], texto: string) => ({ status: 'ok', provider: 'claude', label: 'Participante A', raw: '', structured: { interacoes: [{ alvo_argumento_id: 'B1', tipo: 'questionamento', texto }], novos_riscos: riscos, pontos_sem_dados: [], trouxe_argumento_novo: novo, acoes_propostas: [] } }) as never;
    const seen = new Set<string>();
    expect(evaluateRound([mkT(true, ['r1'], 'texto substantivo longo sobre escalabilidade do sistema')], [], seen).progress).toBe(true);
    expect(evaluateRound([mkT(false, ['r1'], 'outro texto totalmente diferente sobre custos de nuvem')], [], seen).progress).toBe(false);
    expect(evaluateRound([mkT(true, [], 'Concordo.')], [], seen).progress).toBe(false);
  });
  it('rótulos anônimos são embaralhados de forma determinística por reunião', () => {
    const a = assignLabels('reuniao-1', ['claude', 'codex', 'gemini']);
    expect(assignLabels('reuniao-1', ['claude', 'codex', 'gemini'])).toEqual(a);
    expect(new Set(Object.values(a)).size).toBe(3);
    const variants = new Set(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'].map((m) => JSON.stringify(assignLabels(m, ['claude', 'codex', 'gemini']))));
    expect(variants.size).toBeGreaterThan(1);
  });
});

describe('ações web (puro)', () => {
  it('só permite http/https e converte pesquisa', () => {
    expect(validateWebUrl('example.com')).toBe('https://example.com/');
    expect(() => validateWebUrl('javascript:alert(1)')).toThrow();
    expect(() => validateWebUrl('file:///c:/x')).toThrow();
    expect(addressToUrl('como fazer pão')).toContain('duckduckgo.com/?q=');
    expect(addressToUrl('https://a.com/x')).toBe('https://a.com/x');
  });
  it('gera scripts seguros (strings escapadas)', () => {
    const s = buildWebScript({ tipo: 'acao_web', acao_web: 'preencher', seletor: '#a"); alert(1);//', valor: 'v', caminho: '', destino: '', conteudo: '', comando: '', url: '', justificativa: '' });
    expect(s).toContain(JSON.stringify('#a"); alert(1);//'));
    expect(() => buildWebScript({ tipo: 'acao_web', acao_web: 'navegar', seletor: '', valor: '', caminho: '', destino: '', conteudo: '', comando: '', url: '', justificativa: '' })).toThrow();
  });
});

describe('repo: rewindToEvent (editar prompt e voltar no tempo)', () => {
  it('descarta o evento alvo e os posteriores e recalcula cycleCount', async () => {
    const { MeetingRepo } = await import('../src/core/meetings/repo');
    const repo = new MeetingRepo(tmp(), {
      limits: DEFAULT_LIMITS,
      participants: () => [
        { provider: 'claude', enabled: true, model: '', effort: '' },
        { provider: 'codex', enabled: true, model: '', effort: '' },
        { provider: 'gemini', enabled: true, model: '', effort: '' }
      ]
    });
    const m = repo.create({ name: 'Teste', subject: '' });
    repo.appendEvent(m.id, { id: 'c1', type: 'chair', cycle: 1, kind: 'pauta', text: 'Oi', at: '2026-01-01T00:00:00Z', attachments: [] });
    repo.appendEvent(m.id, { id: 't1', type: 'turn', cycle: 1, stage: 1, round: 0, kind: 'chat', provider: 'claude', model: '', label: 'Participante A', role: 'Resposta', status: 'ok', error: '', raw: 'Olá!', structured: null, parseWarning: '', startedAt: '', durationMs: 100, sentFiles: [], imageNotice: '' });
    repo.appendEvent(m.id, { id: 'c2', type: 'chair', cycle: 2, kind: 'pauta', text: 'Pergunta errada', at: '2026-01-01T00:01:00Z', attachments: [] });
    repo.appendEvent(m.id, { id: 's2', type: 'stage', cycle: 2, stage: 1, round: 0, text: 'Etapa 1', at: '2026-01-01T00:01:01Z' });
    repo.update(m.id, { cycleCount: 2, state: 'Concluída' });

    const r = repo.rewindToEvent(m.id, 'c2');
    expect(r.prevMode).toBe('debate');
    expect(r.removed).toBe(2);
    expect(repo.events(m.id).map((e) => e.id)).toEqual(['c1', 't1']);
    expect(repo.get(m.id).cycleCount).toBe(1);
    expect(repo.get(m.id).state).toBe('Concluída');

    const r0 = repo.rewindToEvent(m.id, 'c1');
    expect(r0.prevMode).toBe('rapido');
    expect(repo.events(m.id)).toEqual([]);
    expect(repo.get(m.id).cycleCount).toBe(0);
    expect(repo.get(m.id).state).toBe('Rascunho');
  });
});
