import { useNotesStoreApi } from '../../notes';
import { SettingsView } from '../../settings';
import { MobileAppBar } from './MobileAppBar';

/** Pushed Settings screen: back app bar + the SettingsView mobile layout. */
export function MobileSettings() {
  const notes = useNotesStoreApi();
  return (
    <section
      data-testid="mobile-settings"
      className="mobile-screen-push absolute inset-0 z-20 flex flex-col bg-app"
    >
      <MobileAppBar title="Settings" onBack={() => notes.getState().closeSettings()} />
      <SettingsView mobile />
    </section>
  );
}
