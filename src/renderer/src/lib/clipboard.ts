import { toast } from './toast';

export async function copyText(text: string, label = 'Copiado.'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.ok(label);
  } catch {
    toast.error('Não foi possível copiar para a área de transferência.');
  }
}
