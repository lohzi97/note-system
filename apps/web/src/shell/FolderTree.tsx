import { useNotesStore, useNotesStoreApi, type FolderNode } from '../notes';

export interface FolderTreeProps {
  nodes: FolderNode[];
  /** Desktop renders the compact sidebar rows; mobile renders 48 px touch rows. */
  variant?: 'desktop' | 'mobile' | undefined;
  onNavigate?: (() => void) | undefined;
}

function FolderRow({
  node,
  depth,
  variant,
  onNavigate,
}: {
  node: FolderNode;
  depth: number;
  variant: 'desktop' | 'mobile';
  onNavigate?: (() => void) | undefined;
}) {
  const notes = useNotesStoreApi();
  const collapsed = useNotesStore((state) => state.collapsedFolders[node.path] === true);
  const desktopActive = useNotesStore(
    (state) => state.currentFolder === node.path && state.view === 'notes',
  );
  const mobileActive = useNotesStore(
    (state) => state.mobileScope.kind === 'folder' && state.mobileScope.folder === node.path,
  );
  const active = variant === 'mobile' ? mobileActive : desktopActive;
  const hasChildren = node.folders.length > 0;

  const toggle = () => notes.getState().toggleFolder(node.path);
  const select = () => {
    const state = notes.getState();
    state.setSearchQuery('');
    if (variant === 'mobile') {
      state.setMobileScope({ kind: 'folder', folder: node.path });
      return;
    }
    state.setCurrentFolder(node.path);
    state.setView('notes');
    onNavigate?.();
  };

  return (
    <div>
      {variant === 'desktop' ? (
        <div className="flex items-center" style={{ paddingLeft: depth * 12 }}>
          <button
            type="button"
            aria-label={collapsed ? `Expand ${node.name}` : `Collapse ${node.name}`}
            aria-expanded={!collapsed}
            data-testid="folder-toggle"
            disabled={!hasChildren}
            onClick={toggle}
            className={`flex h-6 w-5 shrink-0 items-center justify-center rounded text-[10px] text-fg-faint ${
              hasChildren ? 'hover:bg-hover hover:text-fg-secondary' : 'invisible'
            }`}
          >
            {collapsed ? '▸' : '▾'}
          </button>
          <button
            type="button"
            data-testid="folder-row"
            data-folder={node.path}
            aria-pressed={active}
            onClick={select}
            className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-sm ${
              active ? 'bg-active font-medium text-accent-text' : 'text-fg-secondary hover:bg-hover'
            }`}
          >
            <span className="truncate">{node.name}</span>
            <span className="shrink-0 text-xs tabular-nums text-fg-faint">{node.count}</span>
          </button>
        </div>
      ) : (
        <div className="flex h-12 items-center pr-2" style={{ paddingLeft: 8 + depth * 16 }}>
          <button
            type="button"
            aria-label={collapsed ? `Expand ${node.name}` : `Collapse ${node.name}`}
            aria-expanded={!collapsed}
            data-testid="folder-toggle"
            disabled={!hasChildren}
            onClick={toggle}
            className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors duration-150 active:bg-hover active:text-fg ${
              hasChildren ? '' : 'invisible'
            }`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`h-4 w-4 transition-transform duration-150 ${
                collapsed ? '-rotate-90' : ''
              }`}
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            data-testid="folder-row"
            data-folder={node.path}
            aria-pressed={active}
            onClick={select}
            className={`flex h-12 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-3 text-left text-base leading-6 transition-colors duration-150 active:bg-hover ${
              active ? 'bg-selected text-accent-text' : 'text-fg'
            }`}
          >
            <span className="truncate">{node.name}</span>
            <span className="shrink-0 text-[13px] leading-[18px] tabular-nums text-fg-muted">
              {node.count}
            </span>
          </button>
        </div>
      )}
      {!collapsed &&
        node.folders.map((child) => (
          <FolderRow
            key={child.path}
            node={child}
            depth={depth + 1}
            variant={variant}
            onNavigate={onNavigate}
          />
        ))}
    </div>
  );
}

/** Recursive folder tree shared by the desktop Sidebar and the mobile Browse screen. */
export function FolderTree({ nodes, variant = 'desktop', onNavigate }: FolderTreeProps) {
  return (
    <div
      className={variant === 'desktop' ? 'mt-1 space-y-0.5' : 'space-y-0.5 px-2'}
      data-testid="folder-tree"
    >
      {nodes.map((node) => (
        <FolderRow
          key={node.path}
          node={node}
          depth={0}
          variant={variant}
          onNavigate={onNavigate}
        />
      ))}
    </div>
  );
}

export interface FlatFolder {
  path: string;
  name: string;
  depth: number;
}

/** Depth-first folder list for pickers ("Move to folder"). */
export function flattenFolders(nodes: FolderNode[], depth = 0): FlatFolder[] {
  return nodes.flatMap((node) => [
    { path: node.path, name: node.name, depth },
    ...flattenFolders(node.folders, depth + 1),
  ]);
}
