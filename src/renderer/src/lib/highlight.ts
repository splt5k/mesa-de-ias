// Tokenizador leve (sem dependências) para destaque de código nos blocos Markdown.
export interface Token { text: string; cls: string }

const KEYWORDS = new Set((
  'abstract as async await break case catch class const continue def default defer del do elif else enum except export extends ' +
  'false final finally fn for from func function go if implements import in interface is lambda let match new nil none null of ' +
  'package pass private protected public pub raise return select self static struct super switch this throw true try type ' +
  'typeof undefined use var void while with yield and or not select where insert update delete create table param'
).split(' '));

const HASH_COMMENT = new Set(['py', 'python', 'sh', 'bash', 'shell', 'zsh', 'yaml', 'yml', 'toml', 'ps1', 'powershell', 'dockerfile', 'ruby', 'rb', 'conf', 'ini']);

const RE_HASH = /(#[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;
const RE_SQL = /(--[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;
const RE_C = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;

export function highlight(code: string, lang: string): Token[] {
  const l = (lang || '').toLowerCase();
  if (code.length > 20_000) return [{ text: code, cls: '' }];
  const re = HASH_COMMENT.has(l) ? RE_HASH : l === 'sql' ? RE_SQL : RE_C;
  re.lastIndex = 0;
  const out: Token[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (text: string, cls: string): void => {
    if (!text) return;
    const prev = out[out.length - 1];
    if (prev && prev.cls === cls) prev.text += text; else out.push({ text, cls });
  };
  while ((m = re.exec(code)) !== null) {
    push(code.slice(last, m.index), '');
    if (m[1]) push(m[0], 'tok-c');
    else if (m[2]) push(m[0], 'tok-s');
    else if (m[3]) push(m[0], 'tok-n');
    else push(m[0], KEYWORDS.has(m[0].toLowerCase()) ? 'tok-k' : '');
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  push(code.slice(last), '');
  return out;
}
