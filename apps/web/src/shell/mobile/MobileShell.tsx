import { useCallback } from 'react';
import { MobileEditorScreen } from '../../editor/mobile/MobileEditorScreen';
import { useNotesStore, useNotesStoreApi } from '../../notes';
import { useAppContext } from '../../state';
import { MobileAppBar, SyncDot } from './MobileAppBar';
import { MobileBrowse } from './MobileBrowse';
import { MobileList } from './MobileList';
import { MobileSettings } from './MobileSettings';
import { useMobileHistory } from './use-mobile-history';

/**
 * Phone shell (below the `md` breakpoint): the list stays mounted underneath pushed screens so
 * its scroll position survives, while editor/browse/settings are full-screen pushes.
 */
export function MobileShell() {
  const { engine } = useAppContext();
  const notes = useNotesStoreApi();
  const screen = useNotesStore((state) => state.mobileScreen);
  const selectedId = useNotesStore((state) => state.selectedId);
  const mobileScope = useNotesStore((state) => state.mobileScope);
  const mobileFocusTitle = useNotesStore((state) => state.mobileFocusTitle);

  useMobileHistory(screen);

  const handleEditorBack = useCallback(() => {
    void engine?.flush();
    notes.getState().closeEditor();
  }, [engine, notes]);

  const view =
    screen === 'settings'
      ? 'settings'
      : screen === 'list' && mobileScope.kind === 'trash'
        ? 'trash'
        : 'notes';

  return (
    <div
      data-testid="app"
      data-view={view}
      data-mobile="true"
      className="relative flex h-dvh flex-col overflow-hidden bg-app text-fg"
    >
      <MobileList active={screen === 'list'} />
      {screen === 'editor' &&
        (selectedId !== null ? (
          <MobileEditorScreen
            noteId={selectedId}
            onBack={handleEditorBack}
            focusTitleOnMount={mobileFocusTitle}
          />
        ) : (
          <section
            data-testid="mobile-editor"
            className="mobile-editor mobile-screen-push absolute inset-0 z-20 flex flex-col bg-app"
          >
            <MobileAppBar
              title="Note"
              titleClassName="text-[17px] leading-[22px] font-semibold"
              onBack={handleEditorBack}
              right={<SyncDot />}
            />
            <div className="flex min-h-0 flex-1 items-center justify-center bg-pane p-8 text-center text-[15px] text-fg-muted">
              Select a note to start editing.
            </div>
          </section>
        ))}
      {screen === 'browse' && <MobileBrowse />}
      {screen === 'settings' && <MobileSettings />}
    </div>
  );
}
