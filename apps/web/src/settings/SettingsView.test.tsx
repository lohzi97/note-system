import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultServerUrl, useSettingsStore } from './settings-store';
import { SettingsView } from './SettingsView';
import type { ExportOutcome } from '../export/exportVault';

const exportMocks = vi.hoisted(() => ({
  exportVault: vi.fn(),
  isAndroidTauri: vi.fn(() => false),
}));

vi.mock('../export/exportVault', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../export/exportVault')>();
  return {
    ...actual,
    exportVault: exportMocks.exportVault,
    isAndroidTauri: exportMocks.isAndroidTauri,
  };
});

let container: HTMLDivElement;
let root: Root;

async function renderView(mobile = false): Promise<void> {
  await act(async () => {
    root.render(<SettingsView mobile={mobile} />);
  });
}

function exportButton(): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('[data-testid="export-vault"]');
  if (!button) throw new Error('export button not rendered');
  return button;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.localStorage.clear();
  useSettingsStore.setState({ serverUrl: 'https://notes.example.com', token: 'test-token' });
  exportMocks.exportVault.mockReset();
  exportMocks.isAndroidTauri.mockReset();
  exportMocks.isAndroidTauri.mockReturnValue(false);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  useSettingsStore.setState({ serverUrl: defaultServerUrl(), token: '' });
});

describe('Settings Data section', () => {
  it('shows the export button and helper text on the desktop layout', async () => {
    await renderView();
    const section = container.querySelector('[data-testid="settings-data"]');
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain(
      'Markdown files and attachments exactly as stored on the server.',
    );
    expect(exportButton().textContent).toBe('Export vault (.zip)');
    expect(exportButton().disabled).toBe(false);
    expect(container.querySelector('[data-testid="export-vault-android-hint"]')).toBeNull();
  });

  it('shows the export card on the mobile layout too', async () => {
    await renderView(true);
    const section = container.querySelector('[data-testid="settings-data"]');
    expect(section).not.toBeNull();
    expect(section?.className).toContain('mx-4');
    expect(section?.textContent).toContain(
      'Markdown files and attachments exactly as stored on the server.',
    );
    expect(exportButton().textContent).toBe('Export vault (.zip)');
  });

  it('renders the https:// helper as normal text instead of monospace', async () => {
    await renderView();
    const helperCode = Array.from(container.querySelectorAll('code')).find(
      (element) => element.textContent === 'https://',
    );
    expect(helperCode?.className).toContain('font-sans');
  });

  it('shows Preparing… while exporting, then the filename and size', async () => {
    let resolveExport: (outcome: ExportOutcome) => void = () => undefined;
    exportMocks.exportVault.mockReturnValue(
      new Promise<ExportOutcome>((resolve) => {
        resolveExport = resolve;
      }),
    );
    await renderView();

    await act(async () => {
      exportButton().click();
    });
    expect(exportButton().textContent).toBe('Preparing…');
    expect(exportButton().disabled).toBe(true);

    await act(async () => {
      resolveExport({
        status: 'saved',
        filename: 'notes-vault-2026-12-20.zip',
        bytes: 1536,
        method: 'download',
      });
    });
    expect(container.querySelector('[data-testid="export-status"]')?.textContent).toBe(
      'Downloaded notes-vault-2026-12-20.zip (1.5 KB).',
    );
    expect(exportButton().textContent).toBe('Export vault (.zip)');
    expect(exportButton().disabled).toBe(false);
  });

  it('shows the saved-file confirmation for the desktop shell', async () => {
    exportMocks.exportVault.mockResolvedValue({
      status: 'saved',
      filename: 'vault.zip',
      bytes: 2048,
      method: 'file',
    } satisfies ExportOutcome);
    await renderView();

    await act(async () => {
      exportButton().click();
    });
    expect(container.querySelector('[data-testid="export-status"]')?.textContent).toBe(
      'Saved vault.zip (2.0 KB).',
    );
  });

  it('shows export errors inline', async () => {
    exportMocks.exportVault.mockResolvedValue({
      status: 'error',
      error: 'unauthorized',
    } satisfies ExportOutcome);
    await renderView();

    await act(async () => {
      exportButton().click();
    });
    expect(container.querySelector('[data-testid="export-error"]')?.textContent).toBe(
      'Export failed: unauthorized',
    );
    expect(container.querySelector('[data-testid="export-status"]')).toBeNull();
  });

  it('returns to idle without a message when the save dialog is cancelled', async () => {
    exportMocks.exportVault.mockResolvedValue({ status: 'cancelled' } satisfies ExportOutcome);
    await renderView();

    await act(async () => {
      exportButton().click();
    });
    expect(container.querySelector('[data-testid="export-status"]')).toBeNull();
    expect(container.querySelector('[data-testid="export-error"]')).toBeNull();
    expect(exportButton().textContent).toBe('Export vault (.zip)');
  });

  it('points Android shell users at the web app', async () => {
    exportMocks.isAndroidTauri.mockReturnValue(true);
    await renderView(true);
    expect(
      container.querySelector('[data-testid="export-vault-android-hint"]')?.textContent,
    ).toContain('Use the web app at notes.lohzi.com to export');
  });
});
