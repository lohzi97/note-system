import { dirname } from '../notes/paths';

/** Relative vault path from one folder to a target path, using `..` segments as needed. */
export function relativeVaultPath(fromFolder: string, targetPath: string): string {
  const fromParts = fromFolder.split('/').filter((part) => part !== '');
  const targetParts = targetPath.split('/').filter((part) => part !== '');
  let common = 0;
  while (
    common < fromParts.length &&
    common < targetParts.length - 1 &&
    fromParts[common] === targetParts[common]
  ) {
    common += 1;
  }
  const up = fromParts.slice(common).map(() => '..');
  return [...up, ...targetParts.slice(common)].join('/');
}

/** Percent-encodes a markdown link target while keeping `/` separators (and encoding parens). */
export function encodeMarkdownTarget(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .join('/');
}

/** The link target to insert in a note for an asset, relative to the note's folder. */
export function relativeAssetLink(notePath: string, assetPath: string): string {
  return encodeMarkdownTarget(relativeVaultPath(dirname(notePath), assetPath));
}

/** Inverse of {@link encodeMarkdownTarget} for a single segment-decoded path. */
export function decodeMarkdownTarget(target: string): string {
  return target
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join('/');
}
