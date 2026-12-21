import { useEffect } from 'react';
import { useNotesStore, useNotesStoreApi } from './notes';
import { SettingsView, SetupCard } from './settings';
import {
  ConflictBanners,
  NoteList,
  NoteWorkspace,
  OfflineBanner,
  Sidebar,
  StatusBar,
} from './shell';
import { MobileShell } from './shell/mobile/MobileShell';
import { useIsMobile } from './shell/use-media-query';
import { useAppContext } from './state';
import { UpdateBanner, startUpdateChecker } from './tauri';

export function App() {
  const { configured } = useAppContext();
  const notes = useNotesStoreApi();
  const view = useNotesStore((state) => state.view);
  const summaries = useNotesStore((state) => state.summaries);
  const ready = useNotesStore((state) => state.ready);
  const leftSidebarCollapsed = useNotesStore((state) => state.leftSidebarCollapsed);
  const isMobile = useIsMobile();

  useEffect(() => startUpdateChecker(), []);

  if (isMobile) {
    if (ready && !configured && summaries.length === 0) {
      return (
        <div
          data-testid="app"
          data-view="setup"
          data-mobile="true"
          className="flex h-dvh flex-col overflow-hidden bg-app text-fg"
        >
          <SetupCard mobile />
        </div>
      );
    }
    return <MobileShell />;
  }

  if (view === 'settings') {
    return (
      <div
        data-testid="app"
        data-view="settings"
        className="flex h-screen flex-col overflow-hidden bg-app text-fg"
      >
        <UpdateBanner />
        <div className="flex min-h-0 flex-1">
          <Sidebar />
          <SettingsView onClose={() => notes.getState().setView('notes')} />
        </div>
        <StatusBar />
      </div>
    );
  }

  if (ready && !configured && summaries.length === 0) {
    return (
      <div data-testid="app" data-view="setup" className="h-screen overflow-hidden bg-app text-fg">
        <SetupCard onOpenSettings={() => notes.getState().setView('settings')} />
      </div>
    );
  }

  return (
    <div
      data-testid="app"
      data-view={view}
      className="flex h-screen flex-col overflow-hidden bg-app text-fg"
    >
      <UpdateBanner />
      <OfflineBanner />
      <ConflictBanners />
      <div className="flex min-h-0 flex-1">
        <div
          id="left-sidebar"
          data-testid="left-sidebar"
          className="flex min-h-0 shrink-0"
          hidden={leftSidebarCollapsed}
        >
          <Sidebar />
          <NoteList />
        </div>
        <NoteWorkspace />
      </div>
      <StatusBar />
    </div>
  );
}
