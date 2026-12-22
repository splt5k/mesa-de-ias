import type { AcaoProposta, AcaoTipo } from '../../shared/types';

export interface RiskAssessment {
  risky: boolean;
  reasons: string[];
  destructiveCommands: string[];
  writeActions: number;
  maxPatchLines: number;
  suggestMesa: boolean;
}

const WRITE_ACTION_TYPES = new Set<AcaoTipo>([
  'criar_arquivo',
  'editar_arquivo',
  'mover_arquivo',
  'remover_arquivo'
]);

const CODE_DESTRUCTIVE_PATTERNS: { label: string; re: RegExp }[] = [
  { label: 'rm', re: /\brm\s+(?:-[a-zA-Z]*\s+)*\S+/i },
  { label: 'drop', re: /\bdrop\s+(?:table|database|schema|index|view|collection|trigger|function)\b|\bdrop\b/i },
  { label: 'truncate', re: /\btruncate\b/i },
  { label: 'restart', re: /\brestart\b/i },
  { label: 'reboot', re: /\breboot\b/i },
  { label: 'shutdown', re: /\bshutdown\b/i },
  { label: 'chmod', re: /\bchmod\s+\S+/i },
  { label: 'chown', re: /\bchown\s+\S+/i },
  { label: 'kill', re: /\bkill(?:all)?\s+(?:-[0-9a-zA-Z]+\s+)*\S+/i },
  { label: 'taskkill', re: /\btaskkill\b/i },
  { label: 'del', re: /\bdel\s+(?:\/[a-zA-Z]+\s+)*\S+/i },
  { label: 'remove-item', re: /\bremove-item\b/i },
  { label: 'git reset --hard', re: /\bgit\s+reset\s+--hard\b/i },
  { label: 'git push --force', re: /\bgit\s+push\s+(?:--force(?:-with-lease)?|-f)\b/i },
  { label: 'mkfs', re: /\bmkfs(?:\.[a-z0-9]+)?\b/i },
  { label: 'dd', re: /\bdd\s+(?:if|of)=|\b(?:^|[;&|]\s*)dd\s+\S+/i }
];

// No texto corrido exigimos forma de comando explicita para evitar falsos positivos em prosa pt-BR.
const PROSE_DESTRUCTIVE_PATTERNS: { label: string; re: RegExp }[] = [
  { label: 'rm', re: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+\S+/i },
  { label: 'drop', re: /\bdrop\s+(?:table|database|schema|index|view|collection)\b/i },
  { label: 'truncate', re: /\btruncate\s+(?:table\s+\S+|-[a-zA-Z]+\s+\S+)/i },
  { label: 'restart', re: /\b(?:systemctl|service|docker|docker-compose|docker\s+compose|pm2)\s+restart\b/i },
  { label: 'reboot', re: /\breboot\b/i },
  { label: 'shutdown', re: /\bshutdown\s+(?:-[a-zA-Z]+|\/[a-zA-Z]+|now)\b/i },
  { label: 'chmod', re: /\bchmod\s+(?:-R\s+)?[0-7]{3,4}\b/i },
  { label: 'chown', re: /\bchown\s+(?:-R\s+)?[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+/i },
  { label: 'kill', re: /\bkill(?:all)?\s+-9\s+\S+/i },
  { label: 'taskkill', re: /\btaskkill\s+\//i },
  { label: 'del', re: /\bdel\s+\/[fsqFSQ]/i },
  { label: 'remove-item', re: /\bremove-item\b/i },
  { label: 'git reset --hard', re: /\bgit\s+reset\s+--hard\b/i },
  { label: 'git push --force', re: /\bgit\s+push\s+(?:--force(?:-with-lease)?|-f)\b/i },
  { label: 'mkfs', re: /\bmkfs(?:\.[a-z0-9]+)?\s+\S+/i },
  { label: 'dd', re: /\bdd\s+if=/i }
];

function extractCodeBlocks(text: string): { lang: string; body: string }[] {
  const blocks: { lang: string; body: string }[] = [];
  const re = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    blocks.push({ lang: (m[1] || '').toLowerCase(), body: m[2] || '' });
  }
  return blocks;
}

function extractInlineCode(text: string): string[] {
  const withoutFences = text.replace(/```[\s\S]*?```/g, '');
  const out: string[] = [];
  const re = /`([^`\r\n]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withoutFences)) !== null) {
    out.push(m[1]);
  }
  return out;
}

function countLines(s: string): number {
  if (!s) return 0;
  return s.split(/\r?\n/).length;
}

function countDiffPatchLines(body: string): number {
  const lines = body.split(/\r?\n/);
  let changed = 0;
  for (const line of lines) {
    if ((line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))) {
      changed++;
    }
  }
  return changed > 0 ? changed : lines.length;
}

function collectMatches(source: string, patterns: { label: string; re: RegExp }[], found: Set<string>): void {
  if (!source) return;
  for (const p of patterns) {
    if (p.re.test(source)) found.add(p.label);
  }
}

export function assessResponseRisk(opts: {
  text: string;
  actions?: AcaoProposta[];
  patchMaxLines?: number;
}): RiskAssessment {
  const patchMaxLines = opts.patchMaxLines ?? 40;
  const text = opts.text ?? '';
  const actions = opts.actions ?? [];
  const reasons: string[] = [];
  const destructive = new Set<string>();

  let writeActions = 0;
  let maxPatchLines = 0;

  for (const act of actions) {
    if (WRITE_ACTION_TYPES.has(act.tipo)) {
      writeActions++;
      if ((act.tipo === 'criar_arquivo' || act.tipo === 'editar_arquivo') && act.conteudo) {
        const lines = countLines(act.conteudo);
        if (lines > maxPatchLines) maxPatchLines = lines;
      }
    }
    if (act.comando) {
      collectMatches(act.comando, CODE_DESTRUCTIVE_PATTERNS, destructive);
    }
  }

  const blocks = extractCodeBlocks(text);
  for (const blk of blocks) {
    if (blk.lang === 'diff' || blk.lang === 'patch') {
      const diffLines = countDiffPatchLines(blk.body);
      if (diffLines > maxPatchLines) maxPatchLines = diffLines;
    } else {
      collectMatches(blk.body, CODE_DESTRUCTIVE_PATTERNS, destructive);
    }
  }

  for (const inline of extractInlineCode(text)) {
    collectMatches(inline, CODE_DESTRUCTIVE_PATTERNS, destructive);
  }

  const plainText = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\r\n]+`/g, '');
  collectMatches(plainText, PROSE_DESTRUCTIVE_PATTERNS, destructive);

  const destructiveCommands = [...destructive];
  if (writeActions > 0) {
    reasons.push(`${writeActions} acao(oes) de escrita local proposta(s)`);
  }
  if (destructiveCommands.length > 0) {
    reasons.push(`Comando(s) destrutivo(s) detectado(s): ${destructiveCommands.join(', ')}`);
  }
  if (maxPatchLines > patchMaxLines) {
    reasons.push(`Patch grande (${maxPatchLines} linhas; limite: ${patchMaxLines})`);
  }

  const risky = writeActions > 0 || destructiveCommands.length > 0 || maxPatchLines > patchMaxLines;
  const suggestMesa = risky && (destructiveCommands.length > 0 || maxPatchLines > patchMaxLines * 2);

  return {
    risky,
    reasons,
    destructiveCommands,
    writeActions,
    maxPatchLines,
    suggestMesa
  };
}

/**
 * Heuristica simples em pt-BR para sugerir comando inverso ou verificacao de rollback SSH.
 */
export function suggestInverseSshCommand(command: string): string {
  const cmd = (command ?? '').trim();
  if (!cmd) return 'Sem comando informado; verifique manualmente o estado do servidor.';

  const systemctlStart = cmd.match(/\b(sudo\s+)?systemctl\s+start\s+(\S+)/i);
  if (systemctlStart) {
    const sudo = systemctlStart[1] ? 'sudo ' : '';
    return `${sudo}systemctl stop ${systemctlStart[2]}`;
  }
  const systemctlStop = cmd.match(/\b(sudo\s+)?systemctl\s+stop\s+(\S+)/i);
  if (systemctlStop) {
    const sudo = systemctlStop[1] ? 'sudo ' : '';
    return `${sudo}systemctl start ${systemctlStop[2]}`;
  }
  const systemctlEnable = cmd.match(/\b(sudo\s+)?systemctl\s+enable\s+(\S+)/i);
  if (systemctlEnable) {
    const sudo = systemctlEnable[1] ? 'sudo ' : '';
    return `${sudo}systemctl disable ${systemctlEnable[2]}`;
  }
  const systemctlDisable = cmd.match(/\b(sudo\s+)?systemctl\s+disable\s+(\S+)/i);
  if (systemctlDisable) {
    const sudo = systemctlDisable[1] ? 'sudo ' : '';
    return `${sudo}systemctl enable ${systemctlDisable[2]}`;
  }
  const systemctlRestart = cmd.match(/\b(sudo\s+)?systemctl\s+restart\s+(\S+)/i);
  if (systemctlRestart) {
    const sudo = systemctlRestart[1] ? 'sudo ' : '';
    return `Restart sem inverso automatico; verifique com: ${sudo}systemctl status ${systemctlRestart[2]}`;
  }

  const serviceStart = cmd.match(/\b(sudo\s+)?service\s+(\S+)\s+start\b/i);
  if (serviceStart) {
    const sudo = serviceStart[1] ? 'sudo ' : '';
    return `${sudo}service ${serviceStart[2]} stop`;
  }
  const serviceStop = cmd.match(/\b(sudo\s+)?service\s+(\S+)\s+stop\b/i);
  if (serviceStop) {
    const sudo = serviceStop[1] ? 'sudo ' : '';
    return `${sudo}service ${serviceStop[2]} start`;
  }

  const dockerStart = cmd.match(/\bdocker\s+start\s+(\S+)/i);
  if (dockerStart) return `docker stop ${dockerStart[1]}`;
  const dockerStop = cmd.match(/\bdocker\s+stop\s+(\S+)/i);
  if (dockerStop) return `docker start ${dockerStop[1]}`;
  if (/\bdocker(?:[\s-]+)compose\s+up\b/i.test(cmd)) {
    return 'docker compose down';
  }

  const mkdirMatch = cmd.match(/\b(sudo\s+)?mkdir(?:\s+-p)?\s+("[^"]+"|'[^']+'|\S+)/i);
  if (mkdirMatch) {
    const sudo = mkdirMatch[1] ? 'sudo ' : '';
    return `${sudo}rmdir ${mkdirMatch[2]}`;
  }

  const mvMatch = cmd.match(/\b(sudo\s+)?mv(?:\s+-[a-zA-Z]+)*\s+("[^"]+"|'[^']+'|\S+)\s+("[^"]+"|'[^']+'|\S+)/i);
  if (mvMatch) {
    const sudo = mvMatch[1] ? 'sudo ' : '';
    return `${sudo}mv ${mvMatch[3]} ${mvMatch[2]}`;
  }

  if (/\b(?:chmod|chown)\b/i.test(cmd)) {
    return "Restaure manualmente a permissao/proprietario anterior (salve antes com: stat -c '%a %U:%G' <alvo>).";
  }

  if (/\b(?:rm|drop|truncate|mkfs|dd|del|remove-item)\b/i.test(cmd)) {
    return 'Acao potencialmente irreversivel: nao ha comando inverso automatico. Restaure a partir de backup antes de prosseguir.';
  }

  return 'Verifique manualmente o resultado e mantenha backup/snapshot antes de reverter.';
}
