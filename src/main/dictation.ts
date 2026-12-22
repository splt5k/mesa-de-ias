import { spawn } from 'node:child_process';

/**
 * Dispara o Windows Voice Typing (Win+H) diretamente no campo focado do Electron.
 * Permite ditado em tempo real em pt-BR no Windows 10/11 mesmo sem API cloud do Chromium.
 */
export function triggerWindowsVoiceTyping(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      reject(new Error('Ditado nativo do Windows disponivel apenas no Windows.'));
      return;
    }
    const script = [
      'Add-Type -TypeDefinition @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      'public static class MesaKeybd {',
      '  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);',
      '}',
      '"@;',
      '[MesaKeybd]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero);',
      '[MesaKeybd]::keybd_event(0x48, 0, 0, [UIntPtr]::Zero);',
      'Start-Sleep -Milliseconds 40;',
      '[MesaKeybd]::keybd_event(0x48, 0, 2, [UIntPtr]::Zero);',
      '[MesaKeybd]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero);'
    ].join(' ');

    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore'
    });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ok */ }
      resolve();
    }, 3000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 || code === null) resolve();
      else reject(new Error(`Falha ao abrir ditado do Windows (codigo ${code}).`));
    });
  });
}
