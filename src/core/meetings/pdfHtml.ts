import { PROVIDER_LABEL, type Meeting, type MeetingEvent, type ProviderId, type Turn } from '../../shared/types';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inlineMd(s: string): string {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
  return out;
}

/** Conversor Markdown -> HTML limpo para impressão A4 (títulos, tabelas GFM, listas, blocos de código e parágrafos). */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Bloco de código ```
    if (line.trim().startsWith('```')) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        code.push(lines[i]);
        i++;
      }
      i++;
      html.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }

    // Títulos
    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      const lvl = Math.min(4, h[1].length + 1);
      html.push(`<h${lvl}>${inlineMd(h[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // Tabela GFM
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const splitRow = (r: string) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      html.push(
        `<table><thead><tr>${headers.map((c) => `<th>${inlineMd(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      );
      continue;
    }

    // Lista não ordenada
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].replace(/^\s*[-*•]\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Lista ordenada
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Parágrafo
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      para.push(inlineMd(lines[i]));
      i++;
    }
    html.push(`<p>${para.join('<br/>')}</p>`);
  }
  return html.join('\n');
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const COLOR: Record<ProviderId, string> = {
  claude: '#d97706',
  codex: '#059669',
  gemini: '#2563eb'
};

function turnBodyMarkdown(t: Turn): string {
  if (t.kind === 'chat' || !t.structured) return t.raw || '(sem resposta)';
  const s = t.structured;
  if ('proposta' in s) {
    const parts = [s.proposta];
    if (s.argumentos.length) parts.push('### Argumentos\n' + s.argumentos.map((a) => `- **${a.id} (${a.tipo}):** ${a.texto}`).join('\n'));
    if (s.riscos.length) parts.push('### Riscos\n' + s.riscos.map((r) => `- ${r}`).join('\n'));
    if (s.duvidas.length) parts.push('### Dúvidas\n' + s.duvidas.map((d) => `- ${d}`).join('\n'));
    return parts.join('\n\n');
  }
  if ('interacoes' in s) {
    const parts = [s.interacoes.map((x) => `- **[${x.alvo_argumento_id} · ${x.tipo}]** ${x.texto}`).join('\n')];
    if (s.novos_riscos.length) parts.push('### Novos riscos\n' + s.novos_riscos.map((r) => `- ${r}`).join('\n'));
    return parts.join('\n\n');
  }
  const parts = [`**Posição final:** ${s.posicao_final}`, s.justificativa];
  if (s.divergencias_remanescentes.length) parts.push('### Divergências\n' + s.divergencias_remanescentes.map((d) => `- ${d}`).join('\n'));
  return parts.filter(Boolean).join('\n\n');
}

export function buildConversationPdfHtml(meeting: Meeting, events: MeetingEvent[]): string {
  const project = meeting.workspaceRoot ? meeting.workspaceRoot.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '';
  const activeIas = meeting.participants
    .filter((p) => p.enabled)
    .map((p) => `${PROVIDER_LABEL[p.provider]}${p.model ? ` (${p.model})` : ''}`)
    .join(' · ');

  const blocks: string[] = [];
  for (const e of events) {
    if (e.type === 'chair') {
      const atts = e.attachments.length ? `<div class="atts">Anexos: ${e.attachments.map(esc).join(', ')}</div>` : '';
      blocks.push(`
        <section class="msg user">
          <div class="msg-head">
            <span class="badge user-badge">${e.kind === 'diretriz' ? 'Diretriz' : 'Pergunta'}</span>
            <span class="meta">${fmtDate(e.at)}</span>
          </div>
          <div class="msg-body">${markdownToHtml(e.text)}${atts}</div>
        </section>`);
    } else if (e.type === 'turn') {
      const c = COLOR[e.provider];
      const roleTag = e.kind !== 'chat' ? `<span class="role">${esc(e.role)}</span>` : '';
      const dur = `${Math.max(1, Math.round(e.durationMs / 1000))}s`;
      blocks.push(`
        <section class="msg ai" style="border-left-color:${c}">
          <div class="msg-head">
            <span class="badge" style="background:${c}18;color:${c};border:1px solid ${c}44">${esc(PROVIDER_LABEL[e.provider])}</span>
            ${roleTag}
            <span class="meta">${fmtDate(e.startedAt)} · ${dur}</span>
          </div>
          <div class="msg-body">${e.error ? `<p class="err">${esc(e.error)}</p>` : markdownToHtml(turnBodyMarkdown(e))}</div>
        </section>`);
    } else if (e.type === 'report') {
      const r = e.report;
      const list = (title: string, arr: string[]) => (arr.length ? `<h4>${title}</h4><ul>${arr.map((x) => `<li>${inlineMd(x)}</li>`).join('')}</ul>` : '');
      blocks.push(`
        <section class="msg report">
          <div class="msg-head">
            <span class="badge report-badge">Veredito — Ciclo ${e.cycle}: ${esc(r.outcome)}</span>
            <span class="meta">${fmtDate(e.at)}</span>
          </div>
          <div class="msg-body">
            ${e.narrative ? `<div class="narrative">${markdownToHtml(e.narrative.text)}</div>` : ''}
            ${list('Consensos', r.consensos.map((x) => x.texto))}
            ${list('Divergências', r.divergencias.map((x) => `${x.participante}: ${x.texto}`))}
            ${list('Riscos levantados', r.riscos.map((x) => x.texto))}
          </div>
        </section>`);
    }
  }

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<title>${esc(meeting.name)} — Mesa de IAs</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif; color: #111827; background: #ffffff; margin: 0; padding: 0; font-size: 11pt; line-height: 1.55; }
  .header { border-bottom: 2px solid #e5e7eb; padding-bottom: 14px; margin-bottom: 18px; }
  .kicker { font-size: 9pt; text-transform: uppercase; letter-spacing: 0.08em; color: #2563eb; font-weight: 700; margin-bottom: 4px; }
  h1 { font-size: 20pt; margin: 0 0 6px; color: #0f172a; }
  .subject { color: #475569; font-size: 10.5pt; margin: 0 0 10px; }
  .info { display: flex; flex-wrap: wrap; gap: 14px; font-size: 9pt; color: #64748b; }
  .intro { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; font-size: 9.5pt; color: #475569; margin-bottom: 18px; }
  .msg { border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px 14px; margin-bottom: 14px; background: #ffffff; }
  .msg.user { background: #eff6ff; border-color: #bfdbfe; }
  .msg.ai { border-left: 4px solid #64748b; }
  .msg.report { background: #f8fafc; border-color: #cbd5e1; }
  .msg-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; page-break-after: avoid; }
  .badge { font-size: 8.5pt; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
  .user-badge { background: #2563eb; color: #ffffff; }
  .report-badge { background: #0f172a; color: #ffffff; }
  .role { font-size: 8.5pt; color: #64748b; font-weight: 600; }
  .meta { margin-left: auto; font-size: 8.5pt; color: #94a3b8; }
  .msg-body p { margin: 0 0 8px; }
  .msg-body p:last-child { margin-bottom: 0; }
  .msg-body h2, .msg-body h3, .msg-body h4 { margin: 12px 0 6px; color: #0f172a; page-break-after: avoid; }
  .msg-body h2 { font-size: 13pt; }
  .msg-body h3 { font-size: 11.5pt; }
  .msg-body h4 { font-size: 10.5pt; }
  .msg-body ul, .msg-body ol { margin: 4px 0 10px; padding-left: 20px; }
  .msg-body li { margin-bottom: 4px; }
  .msg-body code { background: #f1f5f9; padding: 1px 4px; border-radius: 4px; font-family: Consolas, monospace; font-size: 9.5pt; }
  .msg-body pre { background: #0f172a; color: #e2e8f0; padding: 10px 12px; border-radius: 8px; overflow-x: auto; font-size: 9pt; page-break-inside: avoid; }
  .msg-body pre code { background: transparent; color: inherit; padding: 0; }
  .msg-body table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 9.5pt; page-break-inside: avoid; }
  .msg-body th, .msg-body td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
  .msg-body th { background: #f1f5f9; font-weight: 600; color: #0f172a; }
  .atts { margin-top: 8px; font-size: 8.5pt; color: #475569; }
  .err { color: #b91c1c; font-weight: 600; }
  .footer { margin-top: 20px; border-top: 1px solid #e5e7eb; padding-top: 8px; font-size: 8.5pt; color: #94a3b8; text-align: center; }
</style>
</head>
<body>
  <header class="header">
    <div class="kicker">Mesa de IAs · Registro de Conversa</div>
    <h1>${esc(meeting.name)}</h1>
    ${meeting.subject ? `<p class="subject">${esc(meeting.subject)}</p>` : ''}
    <div class="info">
      ${project ? `<span><strong>Projeto:</strong> ${esc(project)}</span>` : ''}
      ${activeIas ? `<span><strong>Participantes:</strong> ${esc(activeIas)}</span>` : ''}
      <span><strong>Exportado em:</strong> ${fmtDate(new Date().toISOString())}</span>
    </div>
  </header>
  <div class="intro">
    Este documento registra uma discussão técnica conduzida com múltiplas inteligências artificiais em sequência, onde cada modelo complementa, revisa ou questiona os pontos levantados pelos demais.
  </div>
  ${blocks.join('\n')}
  <footer class="footer">Gerado por Mesa de IAs</footer>
</body>
</html>`;
}
