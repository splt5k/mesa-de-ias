import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ContextItem, MeetingLimits, SentFile } from '../../shared/types';
import { readJson, writeJsonAtomic } from '../storage/atomic';
import { classify, IMAGE_MIME, looksBinary, UNSUPPORTED_NOTE } from './scanner';
import { isInside } from '../resources/workspace';

const safeName = (n: string) => n.replace(/[^\w.\-]+/g, '_').slice(0, 80);

export class ContextStore {
  private file: string;
  private attDir: string;
  constructor(meetingDir: string, private getLimits: () => MeetingLimits) {
    this.file = join(meetingDir, 'context.json');
    this.attDir = join(meetingDir, 'attachments');
  }
  list(): ContextItem[] {
    return readJson<ContextItem[]>(this.file, []);
  }
  private save(items: ContextItem[]) {
    writeJsonAtomic(this.file, items);
  }
  private usedBytes(items: ContextItem[]) {
    return items.reduce((s, i) => s + i.bytes, 0);
  }
  private checkQuota(items: ContextItem[], extra: number) {
    const max = this.getLimits().attachmentsMaxMb * 1024 * 1024;
    if (this.usedBytes(items) + extra > max) throw new Error(`Limite de anexos da reunião (${this.getLimits().attachmentsMaxMb} MB) excedido.`);
  }
  snapshotPath(item: ContextItem) {
    return join(this.attDir, item.snapshot);
  }

  /** Adiciona um arquivo local/UNC ao contexto (snapshot copiado para o pendrive). */
  addFile(path: string, opts: { group?: string; cycle: number; root?: string }): ContextItem {
    const abs = resolve(path);
    if (opts.root && !isInside(opts.root, abs)) throw new Error(`Arquivo fora da pasta selecionada: ${path}`);
    const st = statSync(abs);
    if (!st.isFile()) throw new Error(`Não é um arquivo: ${path}`);
    const items = this.list();
    const name = basename(abs);
    const cls = classify(name);
    const id = randomUUID();
    const limits = this.getLimits();
    let supported = cls !== 'nao_suportado';
    let note = supported ? '' : UNSUPPORTED_NOTE;
    if (supported && st.size > limits.maxFileKb * 1024 && cls === 'texto') {
      supported = false;
      note = `Acima do limite de ${limits.maxFileKb} KB (não enviado)`;
    }
    if (supported && cls === 'texto' && looksBinary(abs)) {
      supported = false;
      note = 'Conteúdo binário (não enviado)';
    }
    let snapshot = '';
    let chars = 0;
    if (supported) {
      this.checkQuota(items, st.size);
      mkdirSync(this.attDir, { recursive: true });
      snapshot = `${id}__${safeName(name)}`;
      copyFileSync(abs, join(this.attDir, snapshot));
      if (cls === 'texto') chars = readFileSync(join(this.attDir, snapshot), 'utf8').length;
    }
    const item: ContextItem = {
      id, kind: cls === 'imagem' ? 'imagem' : 'arquivo', name, origPath: abs, snapshot, chars, bytes: supported ? st.size : 0,
      included: supported, supported, note, addedAt: new Date().toISOString(), addedInCycle: opts.cycle, group: opts.group ?? ''
    };
    items.push(item);
    this.save(items);
    return item;
  }

  addPasted(kind: 'imagem' | 'texto', name: string, data: string, mime: string | undefined, cycle: number): ContextItem {
    const items = this.list();
    const id = randomUUID();
    mkdirSync(this.attDir, { recursive: true });
    let snapshot: string;
    let bytes: number;
    let chars = 0;
    if (kind === 'imagem') {
      const ext = mime === 'image/jpeg' ? '.jpg' : mime === 'image/webp' ? '.webp' : '.png';
      const buf = Buffer.from(data, 'base64');
      this.checkQuota(items, buf.length);
      snapshot = `${id}__${safeName(name || 'imagem')}${extname(name) ? '' : ext}`;
      writeFileSync(join(this.attDir, snapshot), buf);
      bytes = buf.length;
    } else {
      this.checkQuota(items, Buffer.byteLength(data));
      snapshot = `${id}__${safeName(name || 'texto-colado')}.txt`;
      writeFileSync(join(this.attDir, snapshot), data, 'utf8');
      bytes = Buffer.byteLength(data);
      chars = data.length;
    }
    const item: ContextItem = {
      id, kind: kind === 'imagem' ? 'imagem' : 'texto', name: name || (kind === 'imagem' ? 'Imagem colada' : 'Texto colado'), origPath: '', snapshot, chars, bytes,
      included: true, supported: true, note: '', addedAt: new Date().toISOString(), addedInCycle: cycle, group: ''
    };
    items.push(item);
    this.save(items);
    return item;
  }

  setIncluded(id: string, included: boolean) {
    const items = this.list();
    const it = items.find((i) => i.id === id);
    if (!it) throw new Error('Item não encontrado.');
    if (included && !it.supported) throw new Error(it.note || 'Item não suportado.');
    it.included = included;
    this.save(items);
  }
  remove(id: string) {
    const items = this.list();
    const it = items.find((i) => i.id === id);
    if (!it) return;
    if (it.snapshot) rmSync(join(this.attDir, it.snapshot), { force: true });
    this.save(items.filter((i) => i.id !== id));
  }
  readText(id: string): string {
    const it = this.list().find((i) => i.id === id);
    if (!it || !it.snapshot) return '';
    return readFileSync(join(this.attDir, it.snapshot), 'utf8');
  }
  updateText(id: string, text: string) {
    const items = this.list();
    const it = items.find((i) => i.id === id);
    if (!it || it.kind === 'imagem') throw new Error('Item não editável.');
    writeFileSync(join(this.attDir, it.snapshot), text, 'utf8');
    it.chars = text.length;
    it.bytes = Buffer.byteLength(text);
    this.save(items);
  }
  imageDataUrl(id: string): string {
    const it = this.list().find((i) => i.id === id);
    if (!it || it.kind !== 'imagem' || !it.snapshot) return '';
    const ext = extname(it.snapshot).toLowerCase();
    return `data:${IMAGE_MIME[ext] ?? 'image/png'};base64,${readFileSync(join(this.attDir, it.snapshot)).toString('base64')}`;
  }
  exists(id: string) {
    const it = this.list().find((i) => i.id === id);
    return !!it && (!it.snapshot || existsSync(join(this.attDir, it.snapshot)));
  }
}

export interface BuiltContext {
  text: string;
  images: { path: string; mime: string }[];
  sentFiles: SentFile[];
  imageNotice: string;
  notes: string[];
}

/** Hash SHA-256 deterministico dos itens incluidos no contexto. */
export function contextHash(store: ContextStore): string {
  const included = store
    .list()
    .filter((i) => i.included)
    .map((i) => ({ id: i.id, name: i.name, bytes: i.bytes, snapshot: i.snapshot, included: i.included }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return createHash('sha256').update(JSON.stringify(included)).digest('hex');
}

export interface BuildContextOpts {
  budgetChars: number;
  supportsImages: boolean;
  /** ids já entregues a este participante neste ciclo */
  delivered: Set<string>;
  first: boolean;
  forceFull?: boolean;
  sessionResumedClean?: boolean;
}

/**
 * Monta o contexto por participante. Rodada 1: tudo que foi incluído (com orçamento).
 * Rodadas seguintes: delta de referencia so quando sessionResumedClean === true
 * (ou indefinido e !forceFull, para compatibilidade). Caso contrario envia completo.
 */
export function buildContext(store: ContextStore, opts: BuildContextOpts): BuiltContext {
  const items = store.list();
  const sent: SentFile[] = [];
  const notes: string[] = [];
  const images: { path: string; mime: string }[] = [];
  const blocks: string[] = [];
  const refs: string[] = [];
  const allowDelta = !opts.first && !opts.forceFull && (opts.sessionResumedClean === true || opts.sessionResumedClean === undefined);
  let used = 0;
  let imageNotice = '';
  for (const it of items) {
    if (!it.supported) {
      sent.push({ itemId: it.id, name: it.name, status: 'nao_enviado', note: it.note || UNSUPPORTED_NOTE });
      continue;
    }
    if (!it.included) {
      sent.push({ itemId: it.id, name: it.name, status: 'nao_enviado', note: 'Excluído pelo Presidente' });
      continue;
    }
    const already = opts.delivered.has(it.id);
    if (allowDelta && already) {
      refs.push(`- ${it.name} (${it.kind}${it.chars ? `, ${it.chars} caracteres` : ''})`);
      continue;
    }
    if (it.kind === 'imagem') {
      if (opts.supportsImages && store.exists(it.id)) {
        images.push({ path: store.snapshotPath(it), mime: IMAGE_MIME[extname(it.snapshot).toLowerCase()] ?? 'image/png' });
        sent.push({ itemId: it.id, name: it.name, status: 'enviado', note: 'Imagem anexa' });
      } else {
        imageNotice = 'Imagem não enviada: provedor/CLI não suporta neste modo';
        sent.push({ itemId: it.id, name: it.name, status: 'nao_enviado', note: imageNotice });
      }
      continue;
    }
    if (!store.exists(it.id)) {
      sent.push({ itemId: it.id, name: it.name, status: 'nao_enviado', note: 'Snapshot ausente' });
      continue;
    }
    const text = store.readText(it.id);
    const room = opts.budgetChars - used;
    if (room <= 200) {
      sent.push({ itemId: it.id, name: it.name, status: 'nao_enviado', note: 'Orçamento de contexto esgotado' });
      notes.push(`Arquivo "${it.name}" não enviado: orçamento de contexto esgotado.`);
      continue;
    }
    const head = `--- ARQUIVO: ${it.name}${it.group ? ` (pasta ${it.group})` : ''} ---\n`;
    if (text.length + head.length > room) {
      const cut = text.slice(0, room - head.length);
      blocks.push(head + cut + '\n[... TRUNCADO por orçamento de contexto ...]');
      used += room;
      sent.push({ itemId: it.id, name: it.name, status: 'truncado', note: `Truncado: ${cut.length} de ${text.length} caracteres` });
      notes.push(`Arquivo "${it.name}" truncado por orçamento de contexto.`);
    } else {
      blocks.push(head + text);
      used += text.length + head.length;
      sent.push({ itemId: it.id, name: it.name, status: 'enviado', note: `${text.length} caracteres` });
    }
  }
  let out = blocks.join('\n\n');
  if (allowDelta && refs.length) out = `Contexto já entregue anteriormente neste ciclo (referência):\n${refs.join('\n')}\n\n${out ? 'NOVOS anexos:\n' + out : ''}`.trim();
  return { text: out, images, sentFiles: sent, imageNotice, notes };
}

/** Estimativa para avisar o Presidente antes de truncar. */
export function estimateContext(store: ContextStore, budgetChars: number): { total: number; overBudget: boolean } {
  const total = store.list().filter((i) => i.included && i.supported && i.kind !== 'imagem').reduce((s, i) => s + i.chars, 0);
  return { total, overBudget: total > budgetChars };
}
