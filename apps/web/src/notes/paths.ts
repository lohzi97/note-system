import { RelativePath } from '@notes/protocol';

/** Joins vault-relative segments, dropping empty parts and extra slashes. */
export function joinVaultPath(...parts: string[]): string {
  return parts
    .flatMap((part) => part.split('/'))
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/');
}

export function basename(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

/** Folder of a vault path; `''` for notes at the vault root. */
export function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** Filename without the `.md` extension. */
export function stem(path: string): string {
  const name = basename(path);
  return name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name;
}

export function withMarkdownExtension(name: string): string {
  return name.toLowerCase().endsWith('.md') ? name : `${name}.md`;
}

/** True when `path` is a valid vault-relative POSIX path. */
export function isValidVaultPath(path: string): boolean {
  return RelativePath.safeParse(path).success;
}

/** Returns a human-readable reason why a note path is invalid, or null when it is fine. */
export function notePathError(path: string): string | null {
  const parsed = RelativePath.safeParse(path);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? 'invalid path';
  if (!path.toLowerCase().endsWith('.md')) return 'note paths must end with .md';
  return null;
}

/** Makes a single filename/folder segment safe to use as a vault path component. */
export function sanitizeName(name: string): string {
  const cleaned = [...name.normalize('NFC')]
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .replace(/[/\\]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  return cleaned === '' ? 'Untitled' : cleaned.slice(0, 200);
}

/** Sanitises a folder path such as `Projects/2026` segment by segment. */
export function sanitizeFolderPath(input: string): string {
  return input
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')
    .map((segment) => sanitizeName(segment))
    .join('/');
}

/**
 * Picks the first free path of the form `folder/Untitled.md`, `folder/Untitled 1.md`, ….
 */
export function uniquePath(
  existing: Iterable<string>,
  folder: string,
  baseName = 'Untitled.md',
): string {
  const taken = new Set(existing);
  const dir = folder
    .split('/')
    .filter((segment) => segment !== '')
    .join('/');
  const name = withMarkdownExtension(sanitizeName(stem(baseName)));
  const baseStem = stem(name);
  const extension = name.slice(baseStem.length);
  for (let counter = 0; ; counter += 1) {
    const candidateName =
      counter === 0 ? `${baseStem}${extension}` : `${baseStem} ${counter}${extension}`;
    const candidate = dir === '' ? candidateName : `${dir}/${candidateName}`;
    if (!taken.has(candidate)) return candidate;
  }
}
