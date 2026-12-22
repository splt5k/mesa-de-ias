import type { MesaApi } from './api';

type Plain = Exclude<keyof MesaApi, 'on' | 'pathForFile' | 'web'>;
/** Lista completa (checada pelo compilador) dos métodos IPC simples. */
export const METHODS: Record<Plain, true> = {
  appState: true, setup: true, unlock: true, lock: true, updateProfile: true, resetLocalAccess: true, getSettings: true, saveSettings: true,
  openExternal: true, pickFiles: true, listProviders: true, testProvider: true, loginProvider: true, logoutProvider: true, prepareCli: true,
  saveProviderPrefs: true, listMeetings: true, createMeeting: true, getMeeting: true, updateMeeting: true, deleteMeeting: true, startCycle: true, editPrompt: true,
  pause: true, resume: true, stop: true, resumeInterrupted: true, continueOverBudget: true, expandContextTurn: true, escalateToMesa: true,
  setTurnContextIncluded: true, switchBranch: true, rewindCheckpoint: true, listPlaybooks: true, savePlaybook: true, deletePlaybook: true,
  getWorkspaceMemory: true, saveWorkspaceMemory: true, triggerDictation: true, sendDirective: true, generateNarrative: true, addPaths: true, scanFolder: true,
  addFolderSelection: true, addPasted: true, setItemIncluded: true, removeItem: true, readItemText: true, updateItemText: true, getImageDataUrl: true,
  setWorkspace: true, listWorkspace: true, approveAction: true, rejectAction: true, rollbackAction: true, listActions: true, sshConnect: true,
  sshDisconnect: true, sshInput: true, sshStatus: true, sshBuffer: true, exportReport: true, exportPdf: true, reportMarkdown: true
};
export const WEB_METHODS: Record<keyof MesaApi['web'], true> = {
  open: true, newTab: true, closeTab: true, activate: true, navigate: true, back: true, forward: true, reload: true, setBounds: true,
  sendPage: true, sendSelection: true, syncActive: true
};
