import type { AcaoProposta } from '../../shared/types';

/** Somente http/https são navegáveis (bloqueia file:, javascript:, chrome: etc.). */
export function validateWebUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('URL vazia.');
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    throw new Error(`URL inválida: ${input}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Protocolo não permitido: ${u.protocol}`);
  return u.toString();
}

/** Texto digitado na barra de endereço: URL ou pesquisa. */
export function addressToUrl(input: string): string {
  const t = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/i.test(t)) return validateWebUrl(t);
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

const q = (s: string) => JSON.stringify(s);

/** Gera o script executado na página para ações aprovadas (clicar/preencher/extrair). */
export function buildWebScript(a: AcaoProposta): string {
  switch (a.acao_web) {
    case 'clicar':
      return `(() => { const el = document.querySelector(${q(a.seletor)}); if (!el) return 'ERRO: seletor não encontrado'; el.click(); return 'Clique executado em ' + ${q(a.seletor)}; })()`;
    case 'preencher':
      return `(() => { const el = document.querySelector(${q(a.seletor)}); if (!el) return 'ERRO: seletor não encontrado'; const proto = Object.getPrototypeOf(el); const d = Object.getOwnPropertyDescriptor(proto, 'value'); if (d && d.set) d.set.call(el, ${q(a.valor)}); else el.value = ${q(a.valor)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return 'Campo preenchido: ' + ${q(a.seletor)}; })()`;
    case 'extrair':
      return `(() => { const el = ${a.seletor ? `document.querySelector(${q(a.seletor)})` : 'document.body'}; return el ? (el.innerText || el.textContent || '').slice(0, 20000) : 'ERRO: seletor não encontrado'; })()`;
    default:
      throw new Error(`Ação web sem script: ${a.acao_web}`);
  }
}

export const EXTRACT_PAGE_SCRIPT = `(() => ({ title: document.title, url: location.href, text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 30000), selection: String(window.getSelection ? window.getSelection() : '') }))()`;
