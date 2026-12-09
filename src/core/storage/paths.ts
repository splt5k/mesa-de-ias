import { accessSync, constants, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export interface PortablePaths {
  root: string;
  fallback: boolean;
  configFile: string;
  dataDir: string;
  meetingsDir: string;
  sessionsDir: string;
  sessionRuntimeDir: string;
  appStateDir: string;
  cliDir: string;
}

/** Testa permissão real de escrita criando e apagando um arquivo. */
export function canWrite(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, `.w-${process.pid}-${Date.now()}`);
    writeFileSync(probe, 'x');
    unlinkSync(probe);
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function buildPaths(root: string, fallback: boolean): PortablePaths {
  const dataDir = join(root, 'data');
  return {
    root,
    fallback,
    configFile: join(root, 'config.json'),
    dataDir,
    meetingsDir: join(dataDir, 'meetings'),
    sessionsDir: join(dataDir, 'sessions'),
    sessionRuntimeDir: join(dataDir, '.session-runtime'),
    appStateDir: join(dataDir, 'app-state'),
    cliDir: join(root, 'runtime', 'clis')
  };
}

/**
 * Resolve o diretório raiz portable.
 * - Empacotado: PORTABLE_EXECUTABLE_DIR (nunca %TEMP%).
 * - Dev: raiz do projeto.
 * - Fallback: %APPDATA%\MesaDeIAs quando o local não é gravável.
 */
export function resolvePortablePaths(opts: { env?: NodeJS.ProcessEnv; devRoot: string; appData?: string }): PortablePaths {
  const env = opts.env ?? process.env;
  const preferred = env.PORTABLE_EXECUTABLE_DIR || opts.devRoot;
  if (canWrite(preferred)) return ensureDirs(buildPaths(preferred, false));
  const appData = opts.appData ?? env.APPDATA ?? join(env.USERPROFILE ?? '.', 'AppData', 'Roaming');
  const fb = join(appData, 'MesaDeIAs');
  mkdirSync(fb, { recursive: true });
  return ensureDirs(buildPaths(fb, true));
}

function ensureDirs(p: PortablePaths): PortablePaths {
  for (const d of [p.dataDir, p.meetingsDir, p.sessionsDir, p.appStateDir, p.cliDir]) mkdirSync(d, { recursive: true });
  return p;
}
