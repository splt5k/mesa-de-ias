import type { AppState } from '../lib/types';
import { LockScreen, SetupScreen } from './AuthScreens';
import { MainApp } from './MainApp';

export function AuthGate({ state, onRefresh }: { state: AppState; onRefresh: () => Promise<void> }) {
  if (state.firstRun) return <SetupScreen onDone={() => void onRefresh()} />;
  if (state.locked) return <LockScreen ownerName={state.ownerName} onUnlocked={() => void onRefresh()} onReset={() => void onRefresh()} />;
  return <MainApp appState={state} onRefreshState={onRefresh} />;
}
