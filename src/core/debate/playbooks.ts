import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Playbook } from '../../shared/types';
import { readJson, writeJsonAtomic } from '../storage/atomic';

export const BUILTIN_PLAYBOOKS: Playbook[] = [
  {
    id: 'servico-caiu',
    title: 'Servico caiu',
    description: 'Triagem rapida de servico indisponivel (systemd, Docker ou processo) com rollback seguro.',
    category: 'servico',
    builtin: true,
    prompt: [
      'Execute o playbook "Servico caiu" seguindo estritamente a ordem: Diagnostico -> Hipotese -> Correcao -> Verificacao.',
      'Regras:',
      '- Nao altere nada antes de coletar status e logs recentes.',
      '- Prefira comandos somente leitura na etapa de diagnostico (ex.: systemctl status, journalctl -n 80, docker ps -a, docker logs --tail 80).',
      '- Nao exponha segredos, tokens ou .env.',
      '- Indique sempre um comando de verificacao e um plano de rollback.',
      '',
      'Responda exatamente neste formato:',
      '## Veredito',
      'Resumo objetivo da causa provavel e se a acao e segura ou exige Mesa.',
      '',
      '## Comando',
      'Comandos exatos separados por etapa (Diagnostico primeiro; Correcao so apos confirmar a causa).',
      '',
      '## Verificacao',
      'Comando para confirmar que o servico voltou e permanece estavel.',
      '',
      '## Detalhes',
      'Diagnostico, Hipotese, Correcao proposta e rollback.'
    ].join('\n')
  },
  {
    id: 'disco-cheio',
    title: 'Disco cheio',
    description: 'Identificacao segura de consumo de disco e inodes sem remocao cega de dados.',
    category: 'disco',
    builtin: true,
    prompt: [
      'Execute o playbook "Disco cheio" seguindo estritamente a ordem: Diagnostico -> Hipotese -> Correcao -> Verificacao.',
      'Regras:',
      '- Comece com comandos de leitura: df -h, df -i, du -xh --max-depth=1 /var /tmp /home 2>/dev/null | sort -hr | head -n 20.',
      '- Nunca sugira rm -rf cego em diretorios de dados, bancos ou volumes sem listar e confirmar o conteudo antes.',
      '- Priorize limpeza segura (rotacao de logs, journalctl --vacuum-time, docker system df, caches).',
      '',
      'Responda exatamente neste formato:',
      '## Veredito',
      'Onde esta o maior consumo (espaco ou inode) e nivel de risco da limpeza.',
      '',
      '## Comando',
      'Comandos de diagnostico e limpeza segura (com confirmacao antes de remover arquivos).',
      '',
      '## Verificacao',
      'Comando df -h e df -i (e checagem do servico afetado) apos a limpeza.',
      '',
      '## Detalhes',
      'Diagnostico, Hipotese, Correcao sugerida, riscos e prevencao de recorrencia.'
    ].join('\n')
  },
  {
    id: 'erro-build',
    title: 'Erro de build',
    description: 'Investigacao objetiva de falhas de compilacao, empacotamento, tipos ou container build.',
    category: 'build',
    builtin: true,
    prompt: [
      'Execute o playbook "Erro de build" seguindo estritamente a ordem: Diagnostico -> Hipotese -> Correcao -> Verificacao.',
      'Regras:',
      '- Identifique o primeiro erro real (nao apenas erros em cascata).',
      '- Confira versoes de runtime/dependencias, lockfile, imports, tipos e variaveis obrigatorias (sem ler valores de .env).',
      '- Proponha o menor patch possivel e nao esconda erros com any/ignore.',
      '',
      'Responda exatamente neste formato:',
      '## Veredito',
      'Causa raiz do erro de build e impacto.',
      '',
      '## Comando',
      'Comandos para reproduzir/isolar e aplicar a correcao minima.',
      '',
      '## Verificacao',
      'Comando de build/typecheck/teste que prova que a falha foi resolvida.',
      '',
      '## Detalhes',
      'Diagnostico (trecho-chave do log), Hipotese, Correcao proposta e risco de regressao.'
    ].join('\n')
  }
];

const BUILTIN_IDS = new Set(BUILTIN_PLAYBOOKS.map((p) => p.id));

export class PlaybookStore {
  private file: string;

  constructor(appStateDir: string) {
    this.file = join(appStateDir, 'playbooks.json');
  }

  private readCustom(): Playbook[] {
    const raw = readJson<Playbook[]>(this.file, []);
    if (!Array.isArray(raw)) return [];
    return raw.filter((p) => p && typeof p.id === 'string' && !BUILTIN_IDS.has(p.id));
  }

  private writeCustom(items: Playbook[]): void {
    writeJsonAtomic(this.file, items);
  }

  list(): Playbook[] {
    return [...BUILTIN_PLAYBOOKS.map((p) => ({ ...p })), ...this.readCustom()];
  }

  save(p: Omit<Playbook, 'id'> & { id?: string }): Playbook {
    const id = (p.id ?? '').trim() || `custom-${randomUUID().slice(0, 8)}`;
    if (BUILTIN_IDS.has(id)) {
      throw new Error(`Nao e possivel sobrescrever o playbook nativo "${id}".`);
    }
    const title = (p.title ?? '').trim();
    if (!title) throw new Error('Informe o titulo do playbook.');
    const prompt = (p.prompt ?? '').trim();
    if (!prompt) throw new Error('Informe o prompt do playbook.');

    const saved: Playbook = {
      id,
      title,
      description: (p.description ?? '').trim(),
      category: p.category || 'custom',
      prompt,
      builtin: false
    };

    const custom = this.readCustom();
    const idx = custom.findIndex((x) => x.id === id);
    if (idx >= 0) custom[idx] = saved;
    else custom.push(saved);
    this.writeCustom(custom);
    return saved;
  }

  delete(id: string): boolean {
    if (BUILTIN_IDS.has(id)) {
      throw new Error(`Nao e possivel remover o playbook nativo "${id}".`);
    }
    const custom = this.readCustom();
    const next = custom.filter((x) => x.id !== id);
    if (next.length === custom.length) return false;
    this.writeCustom(next);
    return true;
  }
}
