import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { registerPwa } from './pwa';
import { SyncProvider } from './state';
import { initTheme } from './theme';

const container = document.getElementById('root');
if (!container) throw new Error('Root element not found');

// Reconcile the store with the theme the inline script in index.html already applied.
initTheme();

createRoot(container).render(
  <StrictMode>
    <SyncProvider>
      <App />
    </SyncProvider>
  </StrictMode>,
);

registerPwa();
