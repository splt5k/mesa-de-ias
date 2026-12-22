import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type { AcaoProposta, ActionPreview, ActionRecord, ActionStatus, ChangeLogEntry, DiffLine, RollbackResult } from '../../shared/types';
import { appendJsonl, readJson, readJsonl, writeJsonAtomic } from '../storage/atomic';
import { redact } from '../logging/redact';
import { resolveInside } from '../resources/workspace';
import { makeDiff } from './diff';
import {
  gcPreImages as runGcPreImages,
  isGitRepo,
  restoreGitFiles,
  storePreImage,
  twoPhaseRollback,
  type RollbackItemInput
} from './rollback';

export interface ActionExecutors {
  /** executa comando SSH na sessao da reuniao; devolve saida */
  ssh?: (command: string) => Promise<string>;
  sshHost?: () => string;
  /** indica se a sessao SSH atual permite cancelamento remoto */
  sshCancelable?: () => boolean;
  /** executa acao web aprovada; devolve resultado textual */
  web?: (a: AcaoProposta) => Promise<string>;
}

const MAX_TEXT = 200_000;
const clip = (s: string, n = 20_000) => (s.length > n ? s.slice(0, n) + `\n...[cortado: ${s.length} caracteres]` : s);
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

function suggestInverseSsh(cmd: string): string | undefined {
  const c = cmd.trim();
  if (!c) return undefined;
  let m = c.match(/^(\bsudo\s+)?systemctl\s+(start|stop|enable|disable|mask|unmask)\s+(.+)$/i);
  if (m) {
    const invMap: Record<string, string> = {
      start: 'stop',
      stop: 'start',
      enable: 'disable',
      disable: 'enable',
      mask: 'unmask',
      unmask: 'mask'
    };
    const inv = invMap[m[2].toLowerCase()];
    if (inv) return `${m[1] ?? ''}systemctl ${inv} ${m[3]}`;
  }
  m = c.match(/^(\bsudo\s+)?docker\s+(start|stop|pause|unpause)\s+(.+)$/i);
  if (m) {
    const invMap: Record<string, string> = { start: 'stop', stop: 'start', pause: 'unpause', unpause: 'pause' };
    const inv = invMap[m[2].toLowerCase()];
    if (inv) return `${m[1] ?? ''}docker ${inv} ${m[3]}`;
  }
  m = c.match(/^(\bsudo\s+)?mkdir\s+(?:-p\s+)?(.+)$/i);
  if (m) return `${m[1] ?? ''}rmdir ${m[2]}`;
  m = c.match(/^(\bsudo\s+)?mv\s+(\S+)\s+(\S+)$/i);
  if (m) return `${m[1] ?? ''}mv ${m[3]} ${m[2]}`;
  m = c.match(/^(\bsudo\s+)?apt(?:-get)?\s+install\s+(?:-y\s+)?(.+)$/i);
  if (m) return `${m[1] ?? ''}apt remove ${m[2]}`;
  m = c.match(/^(\bsudo\s+)?touch\s+(.+)$/i);
  if (m) return `${m[1] ?? ''}rm ${m[2]}`;
  return undefined;
}

export class ActionManager {
  private actionsFile: string;
  private logFile: string;
  private backupsDir: string;
  private objectsDir: string;
  private journalFile: string;
  /** fila unica FIFO: nenhuma acao concorrente em nenhum recurso */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private meetingDir: string,
    private meetingId: string,
    private getRoot: () => string,
    private exec: ActionExecutors = {},
    private now: () => Date = () => new Date()
  ) {
    this.actionsFile = join(meetingDir, 'actions.json');
    this.logFile = join(meetingDir, 'changelog.jsonl');
    this.backupsDir = join(meetingDir, 'backups');
    this.objectsDir = join(meetingDir, 'objects');
    this.journalFile = join(meetingDir, 'rollback-journal.json');
  }
  setExecutors(e: ActionExecutors) {
    this.exec = e;
  }

  list(): ActionRecord[] {
    return readJson<ActionRecord[]>(this.actionsFile, []);
  }
  log(): ChangeLogEntry[] {
    return readJsonl<ChangeLogEntry>(this.logFile);
  }
  private save(all: ActionRecord[]) {
    writeJsonAtomic(this.actionsFile, all);
  }

  /** Verifica a cadeia de hashes do log (detecta edicao manual do arquivo). */
  verifyLog(): boolean {
    let prev = '';
    for (const e of this.log()) {
      const { hash, ...rest } = e;
      if (e.prevHash !== prev || hash !== sha(prev + JSON.stringify(rest))) return false;
      prev = hash ?? '';
    }
    return true;
  }

  private writeLog(rec: ActionRecord, event: ChangeLogEntry['event'], detail: string, before = '', after = '', output = '') {
    const entries = this.log();
    const prevHash = entries.length ? entries[entries.length - 1].hash ?? '' : '';
    const base: Omit<ChangeLogEntry, 'hash'> = {
      seq: entries.length + 1,
      at: this.now().toISOString(),
      actionId: rec.id,
      event,
      proposedBy: rec.proposedBy,
      resource: rec.resourceKey,
      detail: redact(detail),
      before: redact(clip(before)),
      after: redact(clip(after)),
      output: redact(clip(output)),
      status: rec.status,
      prevHash
    };
    appendJsonl(this.logFile, { ...base, hash: sha(prevHash + JSON.stringify(base)) });
  }

  private resourceKey(p: AcaoProposta): string {
    if (p.tipo === 'executar_ssh') return `ssh:${this.exec.sshHost?.() ?? ''}`;
    if (p.tipo === 'acao_web') return 'web';
    return `arquivo:${p.caminho}`;
  }

  private safeRead(path: string): string | null {
    if (!existsSync(path)) return null;
    const st = statSync(path);
    if (!st.isFile()) return null;
    if (st.size > MAX_TEXT * 5) return null;
    return readFileSync(path, 'utf8');
  }

  buildPreview(p: AcaoProposta): ActionPreview {
    try {
      switch (p.tipo) {
        case 'criar_arquivo': {
          const abs = resolveInside(this.getRoot(), p.caminho);
          return { title: `Criar ${p.caminho}`, lines: makeDiff('', p.conteudo), warning: existsSync(abs) ? 'O arquivo já existe: a execução será recusada (use editar_arquivo).' : '' };
        }
        case 'editar_arquivo': {
          const abs = resolveInside(this.getRoot(), p.caminho);
          const cur = this.safeRead(abs);
          if (cur === null) return { title: `Editar ${p.caminho}`, lines: makeDiff('', p.conteudo), warning: 'Arquivo inexistente: a execução será recusada.' };
          return { title: `Editar ${p.caminho}`, lines: makeDiff(cur, p.conteudo), warning: cur === p.conteudo ? 'Conteúdo idêntico ao atual.' : '' };
        }
        case 'mover_arquivo': {
          const a = resolveInside(this.getRoot(), p.caminho);
          const b = resolveInside(this.getRoot(), p.destino);
          return { title: `Mover ${p.caminho} -> ${p.destino}`, lines: [{ op: '-', text: p.caminho }, { op: '+', text: p.destino }], warning: !existsSync(a) ? 'Origem inexistente.' : existsSync(b) ? 'Destino já existe (será feito backup e substituído).' : '' };
        }
        case 'remover_arquivo': {
          const abs = resolveInside(this.getRoot(), p.caminho);
          const cur = this.safeRead(abs);
          return { title: `Remover ${p.caminho}`, lines: cur === null ? [{ op: '-', text: p.caminho }] : makeDiff(cur, ''), warning: existsSync(abs) ? 'Um backup será feito antes de remover.' : 'Arquivo inexistente.' };
        }
        case 'executar_ssh': {
          const warnings: string[] = [];
          if (!this.exec.ssh) warnings.push('Sessão SSH não conectada.');
          if (this.exec.sshCancelable && !this.exec.sshCancelable()) {
            warnings.push('Aviso: shell remoto nao detectado - este comando pode nao ser cancelavel remotamente.');
          }
          return { title: `SSH em ${this.exec.sshHost?.() || '(não conectado)'}`, lines: [{ op: '+', text: `$ ${p.comando}` }], warning: warnings.join(' ') };
        }
        case 'acao_web':
          return { title: `Web: ${p.acao_web || 'ação'}`, lines: ([['URL', p.url], ['Seletor', p.seletor], ['Valor', p.valor]] as [string, string][]).filter(([, v]) => v).map(([k, v]) => ({ op: '+' as const, text: `${k}: ${v}` })), warning: '' };
      }
    } catch (e) {
      return { title: p.tipo, lines: [], warning: (e as Error).message };
    }
  }

  propose(cycle: number, proposedBy: string, proposal: AcaoProposta): ActionRecord {
    const all = this.list();
    // varias IAs/rodadas podem propor a mesma acao: mantem uma so pendente
    const same = (a: AcaoProposta) => JSON.stringify({ ...a, justificativa: '' });
    const dup = all.find((r) => r.status === 'pendente' && same(r.proposal) === same(proposal));
    if (dup) return dup;
    const rec: ActionRecord = {
      id: randomUUID(), meetingId: this.meetingId, cycle, proposedBy, proposal, status: 'pendente', resourceKey: this.resourceKey(proposal),
      preview: this.buildPreview(proposal), createdAt: this.now().toISOString(), decidedAt: '', executedAt: '', output: '', backupRel: '', editedByChair: false
    };
    all.push(rec);
    this.save(all);
    this.writeLog(rec, 'proposta', rec.preview.title, '', '', '');
    return rec;
  }

  private update(rec: ActionRecord) {
    const all = this.list();
    const i = all.findIndex((r) => r.id === rec.id);
    if (i >= 0) all[i] = rec;
    this.save(all);
  }
  private get(id: string): ActionRecord {
    const r = this.list().find((x) => x.id === id);
    if (!r) throw new Error('Ação não encontrada.');
    return r;
  }

  reject(id: string): ActionRecord {
    const rec = this.get(id);
    if (rec.status !== 'pendente') throw new Error('Só ações pendentes podem ser rejeitadas.');
    rec.status = 'rejeitada';
    rec.decidedAt = this.now().toISOString();
    this.update(rec);
    this.writeLog(rec, 'rejeitada', rec.preview.title);
    return rec;
  }

  /** Aprova (opcionalmente editando antes) e executa na fila unica. */
  approve(id: string, edited?: Partial<AcaoProposta>): Promise<ActionRecord> {
    const run = this.chain.then(() => this.doApprove(id, edited));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doApprove(id: string, edited?: Partial<AcaoProposta>): Promise<ActionRecord> {
    const rec = this.get(id);
    if (rec.status !== 'pendente') throw new Error('Ação não está pendente.');
    if (edited && Object.keys(edited).length) {
      rec.proposal = { ...rec.proposal, ...edited };
      rec.editedByChair = true;
      rec.preview = this.buildPreview(rec.proposal);
      rec.resourceKey = this.resourceKey(rec.proposal);
      this.writeLog(rec, 'editada', 'Editada pelo Presidente antes de executar');
    }
    rec.status = 'aprovada';
    rec.decidedAt = this.now().toISOString();
    this.writeLog(rec, 'aprovada', rec.preview.title);
    let before = '';
    let after = '';
    try {
      const out = await this.execute(rec, (b, a) => {
        before = b;
        after = a;
      });
      rec.status = 'executada';
      rec.output = redact(clip(out));
      rec.executedAt = this.now().toISOString();
      this.update(rec);
      this.writeLog(rec, 'executada', rec.preview.title, before, after, out);
    } catch (e) {
      rec.status = 'falhou';
      rec.output = redact((e as Error).message);
      rec.executedAt = this.now().toISOString();
      this.update(rec);
      this.writeLog(rec, 'falhou', rec.preview.title, before, after, rec.output);
    }
    return rec;
  }

  private backup(rec: ActionRecord, abs: string): string {
    const rel = join(rec.id, basename(abs));
    const dest = join(this.backupsDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(abs, dest);
    return rel;
  }

  private async execute(rec: ActionRecord, snap: (b: string, a: string) => void): Promise<string> {
    const p = rec.proposal;
    const root = this.getRoot();
    switch (p.tipo) {
      case 'criar_arquivo': {
        const abs = resolveInside(root, p.caminho);
        if (existsSync(abs)) throw new Error('O arquivo já existe; use editar_arquivo.');
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, p.conteudo, 'utf8');
        rec.createdPath = abs;
        rec.afterHash = sha(p.conteudo);
        rec.postApplyHash = rec.afterHash;
        rec.reversible = true;
        snap('', p.conteudo);
        return `Arquivo criado: ${p.caminho}`;
      }
      case 'editar_arquivo': {
        const abs = resolveInside(root, p.caminho);
        if (!existsSync(abs)) throw new Error('Arquivo inexistente.');
        const pre = storePreImage(this.objectsDir, abs);
        rec.preHash = pre.hash;
        if (pre.sha) rec.preImageSha = pre.sha;
        if (pre.skippedReason) rec.snapshotSkippedReason = pre.skippedReason;
        const cur = this.safeRead(abs) ?? '';
        rec.backupRel = this.backup(rec, abs);
        writeFileSync(abs, p.conteudo, 'utf8');
        rec.afterHash = sha(p.conteudo);
        rec.postApplyHash = rec.afterHash;
        rec.reversible = !rec.snapshotSkippedReason;
        snap(cur, p.conteudo);
        return `Arquivo editado: ${p.caminho} (backup em backups/${rec.backupRel})`;
      }
      case 'mover_arquivo': {
        const a = resolveInside(root, p.caminho);
        const b = resolveInside(root, p.destino);
        if (!existsSync(a)) throw new Error('Origem inexistente.');
        const pre = storePreImage(this.objectsDir, a);
        rec.preHash = pre.hash;
        if (pre.sha) rec.preImageSha = pre.sha;
        if (pre.skippedReason) rec.snapshotSkippedReason = pre.skippedReason;
        rec.backupRel = this.backup(rec, a);
        if (existsSync(b)) this.backup({ ...rec, id: rec.id + '-destino' } as ActionRecord, b);
        mkdirSync(dirname(b), { recursive: true });
        renameSync(a, b);
        rec.createdPath = b;
        rec.afterHash = sha(readFileSync(b));
        rec.postApplyHash = rec.afterHash;
        rec.reversible = !rec.snapshotSkippedReason;
        snap(p.caminho, p.destino);
        return `Movido: ${p.caminho} -> ${p.destino}`;
      }
      case 'remover_arquivo': {
        const abs = resolveInside(root, p.caminho);
        if (!existsSync(abs)) throw new Error('Arquivo inexistente.');
        const pre = storePreImage(this.objectsDir, abs);
        rec.preHash = pre.hash;
        if (pre.sha) rec.preImageSha = pre.sha;
        if (pre.skippedReason) rec.snapshotSkippedReason = pre.skippedReason;
        const cur = this.safeRead(abs) ?? '';
        rec.backupRel = this.backup(rec, abs);
        unlinkSync(abs);
        rec.reversible = !rec.snapshotSkippedReason;
        snap(cur, '');
        return `Removido: ${p.caminho} (backup em backups/${rec.backupRel})`;
      }
      case 'executar_ssh': {
        if (!this.exec.ssh) throw new Error('Sessão SSH não conectada.');
        rec.reversible = false;
        rec.suggestedInverseCommand = suggestInverseSsh(p.comando);
        const out = await this.exec.ssh(p.comando);
        snap('', `$ ${p.comando}`);
        return out;
      }
      case 'acao_web': {
        if (!this.exec.web) throw new Error('Navegador web indisponível.');
        rec.reversible = false;
        const out = await this.exec.web(p);
        snap('', JSON.stringify({ url: p.url, acao: p.acao_web, seletor: p.seletor }));
        return out;
      }
    }
  }

  /** Desfaz uma acao de arquivo restaurando o backup (ou apagando o arquivo criado). */
  rollback(id: string): Promise<ActionRecord> {
    const run = this.chain.then(() => this.doRollback(id));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doRollback(id: string): Promise<ActionRecord> {
    const rec = this.get(id);
    if (rec.status !== 'executada') throw new Error('Só ações executadas podem ser desfeitas.');
    const p = rec.proposal;
    const root = this.getRoot();
    const changed = (abs: string) => !existsSync(abs) || (rec.afterHash ? sha(readFileSync(abs)) !== rec.afterHash : false);
    switch (p.tipo) {
      case 'criar_arquivo': {
        const abs = resolveInside(root, p.caminho);
        if (changed(abs)) throw new Error('O arquivo foi alterado ou removido depois da criação; desfazer recusado para não perder trabalho.');
        unlinkSync(abs);
        break;
      }
      case 'editar_arquivo': {
        const abs = resolveInside(root, p.caminho);
        if (changed(abs)) throw new Error('O arquivo foi alterado depois da edição; desfazer recusado para não perder trabalho.');
        copyFileSync(join(this.backupsDir, rec.backupRel), abs);
        break;
      }
      case 'mover_arquivo': {
        const a = resolveInside(root, p.caminho);
        const b = resolveInside(root, p.destino);
        if (existsSync(a)) throw new Error('A origem já existe novamente; desfazer recusado.');
        if (changed(b)) throw new Error('O arquivo movido foi alterado depois; desfazer recusado.');
        mkdirSync(dirname(a), { recursive: true });
        renameSync(b, a);
        const destBackup = join(this.backupsDir, rec.id + '-destino', basename(b));
        if (existsSync(destBackup)) copyFileSync(destBackup, b);
        break;
      }
      case 'remover_arquivo': {
        const abs = resolveInside(root, p.caminho);
        if (existsSync(abs)) throw new Error('Já existe um arquivo nesse caminho; desfazer recusado.');
        mkdirSync(dirname(abs), { recursive: true });
        copyFileSync(join(this.backupsDir, rec.backupRel), abs);
        break;
      }
      default:
        throw new Error('Esta ação não é reversível (SSH/Web).');
    }
    rec.status = 'desfeita' as ActionStatus;
    this.update(rec);
    this.writeLog(rec, 'desfeita', `Desfeita: ${rec.preview.title}`);
    return rec;
  }

  /** Rollback em lote via Git snapshot (quando informado) ou 2 fases SHA-256. */
  rollbackBatch(actionIds: string[], opts?: { selectedPaths?: string[]; gitSnapshot?: string }): Promise<RollbackResult> {
    const run = this.chain.then(() => this.doRollbackBatch(actionIds, opts));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doRollbackBatch(actionIds: string[], opts?: { selectedPaths?: string[]; gitSnapshot?: string }): Promise<RollbackResult> {
    const all = this.list();
    const byId = new Map(all.map((r) => [r.id, r]));
    const normPath = (s: string) => s.replace(/\\/g, '/');
    const selectedSet = opts?.selectedPaths ? new Set(opts.selectedPaths.map(normPath)) : null;

    const targets: ActionRecord[] = [];
    const skipped: string[] = [];
    const seen = new Set<string>();

    for (const id of actionIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const rec = byId.get(id);
      if (!rec || rec.status !== 'executada') {
        skipped.push(id);
        continue;
      }
      const p = rec.proposal;
      if (p.tipo === 'executar_ssh' || p.tipo === 'acao_web') {
        skipped.push(id);
        continue;
      }
      if (selectedSet) {
        const hit = selectedSet.has(normPath(p.caminho)) || (p.tipo === 'mover_arquivo' && selectedSet.has(normPath(p.destino)));
        if (!hit) {
          skipped.push(id);
          continue;
        }
      }
      targets.push(rec);
    }

    if (!targets.length) {
      return { ok: true, reverted: [], conflicts: [], skipped, method: 'none' };
    }

    const root = this.getRoot();
    if (opts?.gitSnapshot && isGitRepo(root)) {
      const relSet = new Set<string>();
      for (const rec of targets) {
        if (rec.proposal.caminho) relSet.add(rec.proposal.caminho);
        if (rec.proposal.tipo === 'mover_arquivo' && rec.proposal.destino) relSet.add(rec.proposal.destino);
      }
      const gitRes = restoreGitFiles(root, opts.gitSnapshot, Array.from(relSet));
      if (!gitRes.ok) {
        return { ...gitRes, skipped };
      }
      const revertedIds: string[] = [];
      for (const rec of targets) {
        rec.status = 'desfeita';
        this.update(rec);
        this.writeLog(rec, 'desfeita', `Desfeita (git): ${rec.preview.title}`);
        revertedIds.push(rec.id);
      }
      return { ok: true, reverted: revertedIds, conflicts: [], skipped, method: 'git' };
    }

    const items: RollbackItemInput[] = [];
    for (const rec of [...targets].reverse()) {
      const p = rec.proposal;
      switch (p.tipo) {
        case 'criar_arquivo': {
          let createdPath = rec.createdPath;
          if (!createdPath) {
            try {
              createdPath = resolveInside(root, p.caminho);
            } catch {
              createdPath = p.caminho;
            }
          }
          items.push({
            actionId: rec.id,
            relPath: p.caminho,
            createdPath,
            postApplyHash: rec.postApplyHash ?? rec.afterHash
          });
          break;
        }
        case 'editar_arquivo':
          items.push({
            actionId: rec.id,
            relPath: p.caminho,
            preImageSha: rec.preImageSha,
            postApplyHash: rec.postApplyHash ?? rec.afterHash,
            snapshotSkippedReason: rec.snapshotSkippedReason,
            expectedContent: p.conteudo
          });
          break;
        case 'remover_arquivo':
          items.push({
            actionId: rec.id,
            relPath: p.caminho,
            preImageSha: rec.preImageSha,
            snapshotSkippedReason: rec.snapshotSkippedReason
          });
          break;
        case 'mover_arquivo': {
          let destPath = rec.createdPath;
          if (!destPath) {
            try {
              destPath = resolveInside(root, p.destino);
            } catch {
              destPath = p.destino;
            }
          }
          items.push({
            actionId: rec.id,
            relPath: p.caminho,
            preImageSha: rec.preImageSha,
            snapshotSkippedReason: rec.snapshotSkippedReason
          });
          items.push({
            actionId: rec.id,
            relPath: p.destino,
            createdPath: destPath,
            postApplyHash: rec.postApplyHash ?? rec.afterHash
          });
          break;
        }
      }
    }

    const res = await twoPhaseRollback({
      workspaceRoot: root,
      objectsDir: this.objectsDir,
      journalFile: this.journalFile,
      items
    });

    if (res.ok) {
      const targetMap = new Map(targets.map((t) => [t.id, t]));
      for (const id of res.reverted) {
        const rec = targetMap.get(id);
        if (!rec) continue;
        rec.status = 'desfeita';
        this.update(rec);
        this.writeLog(rec, 'desfeita', `Desfeita (lote): ${rec.preview.title}`);
      }
    }

    return { ...res, skipped };
  }

  /** Lista todos os SHAs de pre-imagem referenciados por acoes executadas nesta reuniao. */
  referencedShas(): Set<string> {
    const out = new Set<string>();
    for (const r of this.list()) {
      if (r.status === 'executada' && r.preImageSha) out.add(r.preImageSha);
    }
    return out;
  }

  /** Coleta de lixo de pre-imagens nao referenciadas em objects/. */
  gcPreImages(referencedShas: Set<string>, opts?: { maxAgeDays?: number; maxBytes?: number; nowMs?: number }): { removed: number; freedBytes: number } {
    return runGcPreImages(this.objectsDir, referencedShas, opts);
  }

  /** Resumo textual dos resultados recentes para devolver as IAs na rodada seguinte. */
  digest(limit = 8): string {
    return this.list()
      .filter((r) => r.status !== 'pendente')
      .slice(-limit)
      .map((r) => `- [${r.status}] ${r.preview.title}${r.output ? ` -> ${clip(r.output, 400)}` : ''}`)
      .join('\n');
  }

  pendingCount(): number {
    return this.list().filter((r) => r.status === 'pendente').length;
  }

  purgeBackups() {
    rmSync(this.backupsDir, { recursive: true, force: true });
  }
}
export type { DiffLine };
