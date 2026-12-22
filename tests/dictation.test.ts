import { describe, expect, it } from 'vitest';
import {
  applyDictationUpdate,
  createDictationBuffer,
  reconcileUserEdit
} from '../src/renderer/src/lib/dictation';

describe('buffer de ditado em tempo real', () => {
  it('substitui apenas o trecho interim anterior [interimStart, interimEnd]', () => {
    let state = createDictationBuffer('Ola');

    const step1 = applyDictationUpdate(state, { interimText: 'mun', cursorPos: state.text.length });
    state = step1.state;
    expect(state.text).toBe('Ola mun');
    expect(state.interimStart).toBe(3);
    expect(state.interimEnd).toBe(7);

    const step2 = applyDictationUpdate(state, { interimText: 'mundo novo', cursorPos: step1.nextCursor });
    state = step2.state;
    expect(state.text).toBe('Ola mundo novo');
    expect(state.interimStart).toBe(3);
    expect(state.interimEnd).toBe(14);

    // Quando o interim vem vazio, remove apenas o trecho parcial sem mexer no restante
    const cleared = applyDictationUpdate(state, { interimText: '', cursorPos: step2.nextCursor });
    expect(cleared.state.text).toBe('Ola');
    expect(cleared.state.interimStart).toBeNull();
    expect(cleared.state.interimEnd).toBeNull();
  });

  it('faz commit de finalDelta seguido de novo interimText com espacamento natural e sem espaco antes de pontuacao', () => {
    let state = createDictationBuffer('');

    const r1 = applyDictationUpdate(state, { finalDelta: 'Verificar logs', interimText: 'do nginx', cursorPos: 0 });
    state = r1.state;
    expect(state.text).toBe('Verificar logs do nginx');

    const r2 = applyDictationUpdate(state, { finalDelta: 'do servidor', interimText: '.', cursorPos: r1.nextCursor });
    state = r2.state;
    expect(state.text).toBe('Verificar logs do servidor.');

    const r3 = applyDictationUpdate(state, { finalDelta: '!', interimText: 'Depois reiniciar', cursorPos: r2.nextCursor });
    state = r3.state;
    expect(state.text).toBe('Verificar logs do servidor! Depois reiniciar');

    const r4 = applyDictationUpdate(state, { finalDelta: 'Depois reiniciar o servico', cursorPos: r3.nextCursor });
    expect(r4.state.text).toBe('Verificar logs do servidor! Depois reiniciar o servico');
    expect(r4.state.interimStart).toBeNull();
    expect(r4.state.interimEnd).toBeNull();
  });

  it('preserva correcao manual do usuario via reconcileUserEdit e nao sobrescreve com proximas palavras ditadas', () => {
    let state = createDictationBuffer('Reiniciar');

    const partial = applyDictationUpdate(state, { interimText: 'ngix agora', cursorPos: state.text.length });
    state = partial.state;
    expect(state.text).toBe('Reiniciar ngix agora');

    // Usuario corrige manualmente "ngix" -> "nginx" no meio do ditado
    const corrected = 'Reiniciar nginx agora';
    state = reconcileUserEdit(state, corrected);
    expect(state.text).toBe(corrected);
    expect(state.interimStart).toBeNull();
    expect(state.interimEnd).toBeNull();

    // Proxima fala do ditado acrescenta sem apagar nem sobrescrever o texto corrigido
    const afterEdit = applyDictationUpdate(state, {
      finalDelta: 'e testar',
      interimText: 'a porta 443',
      cursorPos: corrected.length
    });
    expect(afterEdit.state.text).toBe('Reiniciar nginx agora e testar a porta 443');
    expect(afterEdit.state.text).toContain('nginx');
  });

  it('insere ditado no meio do texto no cursor sem apagar o restante', () => {
    let state = createDictationBuffer('Inicio fim.');
    const cursor = 'Inicio'.length;

    const r1 = applyDictationUpdate(state, { interimText: 'do meio', cursorPos: cursor });
    state = r1.state;
    expect(state.text).toBe('Inicio do meio fim.');

    const r2 = applyDictationUpdate(state, { finalDelta: 'do teste', interimText: 'aqui', cursorPos: r1.nextCursor });
    state = r2.state;
    expect(state.text).toBe('Inicio do teste aqui fim.');

    const r3 = applyDictationUpdate(state, { finalDelta: 'agora', cursorPos: r2.nextCursor });
    expect(r3.state.text).toBe('Inicio do teste agora fim.');
    expect(r3.state.text.endsWith(' fim.')).toBe(true);
  });
});
