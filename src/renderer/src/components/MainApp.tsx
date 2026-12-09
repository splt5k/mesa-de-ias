import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, run } from '../lib/api';
import { useLayoutMode, useMesaEvent, useOnline, useStoredState } from '../lib/hooks';
import { useMeetingDetail } from '../lib/meeting';
import { toast } from '../lib/toast';
import type { AppSettings, AppState, MeetingSummary, ProviderInfo } from '../lib/types';
import type { DockTab } from './Dock';
import { Drawer } from './Drawer';
import { Icon } from './Icon';
import { MeetingView } from './MeetingView';
import { RightPanel, type RightTab } from './RightPanel';
import { ConnectionsScreen, ProfileScreen, SettingsScreen } from './Screens';
import { Sidebar, type Route } from './Sidebar';
import { Button, IconButton } from './ui';

type Panels = AppSettings['panels'];
const DEFAULT_PANELS: Panels = { left: true, right: true, bottom: false };

export function MainApp({ appState, onRefreshState }: { appState: AppState; onRefreshState: () => Promise<void> }) {
  const { mode, height } = useLayoutMode();
  const online = useOnline();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedId, setSelectedId] = useStoredState<string | null>('mesa.selected', null);
  const [route, setRoute] = useState<Route>('main');
  const [leftDrawer, setLeftDrawer] = useState(false);
  const [rightDrawer, setRightDrawer] = useState(false);
  const [rightTab, setRightTab] = useState<RightTab>('resumo');
  const [dockTab, setDockTab] = useState<DockTab>('ai');
  const [dockHeight, setDockHeight] = useStoredState('mesa.dockHeight', 280);
  const [split, setSplit] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [newSignal, setNewSignal] = useState(0);

  const { detail } = useMeetingDetail(route === 'main' ? selectedId : null);
  const panels = settings?.panels ?? DEFAULT_PANELS;

  // ---- carga ----
  const reloadMeetings = useCallback(async () => {
    try { setMeetings(await api().listMeetings()); } catch (e) { toast.error(errMsg(e)); }
  }, []);
  const reloadProviders = useCallback(async () => {
    try { setProviders(await api().listProviders()); } catch (e) { toast.error(errMsg(e)); }
  }, []);
  const reloadSettings = useCallback(async () => {
    try { setSettings(await api().getSettings()); } catch (e) { toast.error(errMsg(e)); }
  }, []);

  useEffect(() => {
    void Promise.all([reloadMeetings(), reloadProviders(), reloadSettings()]).then(() => setLoaded(true));
  }, [reloadMeetings, reloadProviders, reloadSettings]);

  const listTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleList = useCallback(() => {
    clearTimeout(listTimer.current);
    listTimer.current = setTimeout(() => void reloadMeetings(), 200);
  }, [reloadMeetings]);
  useEffect(() => () => clearTimeout(listTimer.current), []);
  useMesaEvent('meeting:changed', scheduleList);
  const lastRunning = useRef('');
  useMesaEvent('meeting:run', (r) => {
    const k = `${r.meetingId}:${r.running}:${r.paused}`;
    if (k !== lastRunning.current) { lastRunning.current = k; scheduleList(); }
  });

  // seleciona uma reunião válida
  useEffect(() => {
    if (!loaded) return;
    if (selectedId && meetings.some((m) => m.id === selectedId)) return;
    const first = meetings.filter((m) => !m.archived)[0] ?? meetings[0];
    setSelectedId(first ? first.id : null);
  }, [loaded, meetings, selectedId, setSelectedId]);

  // ---- painéis ----
  const setPanel = (patch: Partial<Panels>): void => {
    const next = { ...panels, ...patch };
    setSettings((s) => (s ? { ...s, panels: next } : s));
    void api().saveSettings({ panels: next }).catch((e) => toast.error(errMsg(e)));
  };
  const leftInline = mode !== 'narrow' && panels.left;
  const rightInline = mode === 'wide' && panels.right;

  const toggleLeft = (): void => { if (mode === 'narrow') setLeftDrawer((v) => !v); else setPanel({ left: !panels.left }); };
  const toggleRight = (): void => { if (mode === 'wide') setPanel({ right: !panels.right }); else setRightDrawer((v) => !v); };
  const openRight = (tab: RightTab): void => {
    setRightTab(tab);
    if (mode === 'wide') { if (!panels.right) setPanel({ right: true }); } else setRightDrawer(true);
  };
  const openDock = (tab: DockTab): void => { setDockTab(tab); if (!panels.bottom) setPanel({ bottom: true }); setRightDrawer(false); };

  // ---- ações globais ----
  const lock = useCallback(async () => {
    const r = await run(api().lock());
    if (r.ok) await onRefreshState();
  }, [onRefreshState]);

  const goRoute = (r: Route): void => {
    setRoute(r);
    setLeftDrawer(false);
    if (r === 'main') void reloadProviders();
  };
  const select = (id: string): void => { setSelectedId(id); setRoute('main'); setLeftDrawer(false); };

  const openLeftThen = (fn: () => void): void => {
    if (mode === 'narrow') { setLeftDrawer(true); setTimeout(fn, 60); }
    else if (!panels.left) { setPanel({ left: true }); setTimeout(fn, 60); }
    else fn();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === 'n') { e.preventDefault(); openLeftThen(() => setNewSignal((n) => n + 1)); }
      else if (k === 'k') { e.preventDefault(); openLeftThen(() => setFocusSignal((n) => n + 1)); }
      else if (k === 'l') { e.preventDefault(); void lock(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, panels.left, lock]);

  const sidebar = (
    <Sidebar
      meetings={meetings} selectedId={selectedId} route={route} online={online}
      focusSearchSignal={focusSignal} newMeetingSignal={newSignal}
      onSelect={select} onRoute={goRoute} onLock={() => void lock()} onChanged={scheduleList}
      onCreated={(id) => { void reloadMeetings(); select(id); }}
      onDeleted={(id) => { if (id === selectedId) setSelectedId(null); void reloadMeetings(); }}
    />
  );
  const rightPanel = <RightPanel detail={detail} tab={rightTab} onTab={setRightTab} onOpenSsh={() => openDock('ssh')} />;

  const pending = detail?.actions.filter((a) => a.status === 'pendente').length ?? 0;
  const title = route === 'connections' ? 'Conexões' : route === 'settings' ? 'Configurações' : route === 'profile' ? 'Perfil' : detail?.meeting.name ?? '';
  const compact = mode === 'narrow' || height < 700;

  return (
    <div className="flex h-full overflow-hidden bg-bg-0">
      {leftInline && <div className="w-64 shrink-0 border-r border-line">{sidebar}</div>}
      <Drawer open={mode === 'narrow' && leftDrawer} side="left" onClose={() => setLeftDrawer(false)} width={290}>{sidebar}</Drawer>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1 border-b border-line bg-bg-1 px-2 py-1">
          <IconButton icon={mode === 'narrow' ? 'menu' : 'panelLeft'} label={mode === 'narrow' ? 'Abrir reuniões' : leftInline ? 'Recolher barra lateral' : 'Mostrar barra lateral'} active={leftInline || leftDrawer} onClick={toggleLeft} />
          <span className="min-w-0 flex-1 truncate px-2 text-sm font-medium">{title}</span>
          {route === 'main' && detail && (
            <>
              <IconButton icon="panelBottom" label={panels.bottom ? 'Recolher console' : 'Abrir console e recursos'} active={panels.bottom} onClick={() => setPanel({ bottom: !panels.bottom })} />
              <IconButton icon="globe" label="Navegador Web" active={split || (panels.bottom && dockTab === 'web')} onClick={() => (split ? setSplit(false) : openDock('web'))} />
              <span className="relative">
                <IconButton icon="panelRight" label="Quadro da reunião" active={rightInline || rightDrawer} onClick={toggleRight} />
                {pending > 0 && <span className="pointer-events-none absolute -right-0.5 -top-0.5 rounded-full bg-warn px-1 text-[9px] font-bold leading-3 text-bg-0">{pending}</span>}
              </span>
            </>
          )}
        </div>

        {!online && <div className="border-b border-warn/30 bg-warn/10 px-4 py-1 text-xs text-warn">Offline — modo leitura. Você pode consultar o histórico, mas não iniciar novos debates.</div>}

        {route === 'connections' && <ConnectionsScreen providers={providers} onChanged={() => void reloadProviders()} />}
        {route === 'settings' && settings && <SettingsScreen settings={settings} appState={appState} onSaved={() => { void reloadSettings(); void onRefreshState(); }} />}
        {route === 'profile' && <ProfileScreen ownerName={appState.ownerName} onLock={() => void lock()} onSaved={() => void onRefreshState()} />}
        {route === 'main' && (
          detail && settings ? (
            <MeetingView
              detail={detail} providers={providers} compact={compact} online={online} sendOnEnter={settings.sendOnEnter}
              dockOpen={panels.bottom} dockTab={dockTab} dockHeight={dockHeight} dockMaxHeight={Math.max(160, Math.round(height * 0.55))}
              split={split} onDockTab={setDockTab} onDockHeight={setDockHeight} onCloseDock={() => setPanel({ bottom: false })}
              onToggleSplit={() => setSplit((v) => !v)} onOpenConnections={() => goRoute('connections')}
              onOpenSummary={() => openRight('resumo')}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-ink-dim">
              <Icon name="gavel" size={32} className="text-ink-faint" />
              {!loaded ? 'Carregando...' : meetings.length === 0 ? 'Nenhuma reunião ainda. Crie a primeira para convocar a mesa.' : 'Selecione uma reunião na barra lateral.'}
              {loaded && meetings.length === 0 && <Button variant="primary" icon="plus" onClick={() => openLeftThen(() => setNewSignal((n) => n + 1))}>Nova reunião</Button>}
              {mode === 'narrow' && !leftDrawer && <Button onClick={() => setLeftDrawer(true)}>Abrir reuniões</Button>}
            </div>
          )
        )}
      </main>

      {rightInline && route === 'main' && <div className="w-[26rem] shrink-0 border-l border-line">{rightPanel}</div>}
      <Drawer open={mode !== 'wide' && rightDrawer && route === 'main'} side="right" onClose={() => setRightDrawer(false)} width={420}>{rightPanel}</Drawer>
    </div>
  );
}
