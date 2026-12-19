import path from 'node:path';

export interface LinkProcessContext {
  /** Source-relative POSIX path of the page being processed. */
  pageSourceRel: string;
  /** Output-relative POSIX path of the page being processed. */
  pageOutputRel: string;
  /** Source-relative path -> output-relative path for every markdown page. */
  pages: Map<string, string>;
  /** Source-relative paths of assets copied unchanged (same path in the output). */
  assets: Set<string>;
  /** Source-relative paths of skipped CSV files. */
  skipped: Set<string>;
}

export interface ResolvedRef {
  kind: 'image' | 'asset';
  raw: string;
  outputRel: string;
}

export interface LinkRewrite {
  from: string;
  to: string;
}

export interface LinkOutcome {
  body: string;
  internalFound: number;
  rewrites: LinkRewrite[];
  internalUnresolved: string[];
  resolvedRefs: ResolvedRef[];
  unresolvedRefs: Array<{ kind: 'image' | 'asset'; raw: string }>;
  skippedCsvRefs: string[];
  imageRefCount: number;
  assetRefCount: number;
}

interface ParsedLink {
  isImage: boolean;
  destStart: number;
  destEnd: number;
  rawDest: string;
  end: number;
}

function countRun(text: string, start: number, char: string): number {
  let length = 0;
  while (text[start + length] === char) length += 1;
  return length;
}

function findBacktickClose(text: string, from: number, runLength: number): number {
  let index = from;
  while (index < text.length) {
    if (text[index] === '`') {
      const run = countRun(text, index, '`');
      if (run === runLength) return index;
      index += run;
      continue;
    }
    index += 1;
  }
  return -1;
}

interface DestinationSpan {
  start: number;
  end: number;
}

/**
 * Locates the destination inside the text between the parentheses of an inline link,
 * ignoring an optional title and the optional angle brackets around the destination.
 */
function parseDestination(content: string): DestinationSpan | null {
  let start = 0;
  while (start < content.length && /\s/.test(content[start] ?? '')) start += 1;
  let end = content.length;
  while (end > start && /\s/.test(content[end - 1] ?? '')) end -= 1;
  if (start >= end) return null;

  if (content[start] === '<') {
    const close = content.indexOf('>', start + 1);
    if (close === -1 || close >= end) return null;
    return { start: start + 1, end: close };
  }

  const tail = content.slice(start, end);
  const titleMatch = /^([\s\S]+?)\s+(?:"[^"]*"|'[^']*'|\([^()]*\))\s*$/.exec(tail);
  if (titleMatch && titleMatch[1] !== undefined) {
    const prefix = titleMatch[1];
    let destEnd = start + prefix.length;
    while (destEnd > start && /\s/.test(content[destEnd - 1] ?? '')) destEnd -= 1;
    return { start, end: destEnd };
  }
  return { start, end };
}

function parseLinkAt(line: string, open: number, isImage: boolean): ParsedLink | null {
  let depth = 0;
  let close = -1;
  for (let index = open; index < line.length; index += 1) {
    const char = line[index];
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '`') {
      const run = countRun(line, index, '`');
      const closing = findBacktickClose(line, index + run, run);
      if (closing !== -1) {
        index = closing + run - 1;
        continue;
      }
      index += run - 1;
      continue;
    }
    if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close === -1 || line[close + 1] !== '(') return null;

  let innerParens = 0;
  let inAngle = false;
  let closeParen = -1;
  const contentStart = close + 2;
  for (let index = contentStart; index < line.length; index += 1) {
    const char = line[index];
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (inAngle) {
      if (char === '>') inAngle = false;
      continue;
    }
    if (char === '<' && line.slice(contentStart, index).trim() === '') {
      inAngle = true;
      continue;
    }
    if (char === '(') {
      innerParens += 1;
      continue;
    }
    if (char === ')') {
      if (innerParens === 0) {
        closeParen = index;
        break;
      }
      innerParens -= 1;
    }
  }
  if (closeParen === -1) return null;

  const content = line.slice(contentStart, closeParen);
  const span = parseDestination(content);
  if (!span) return null;

  return {
    isImage,
    destStart: contentStart + span.start,
    destEnd: contentStart + span.end,
    rawDest: content.slice(span.start, span.end),
    end: closeParen + 1,
  };
}

function processLine(line: string, visit: (link: ParsedLink) => string | null): string {
  let out = '';
  let index = 0;
  while (index < line.length) {
    const char = line[index];
    if (char === '`') {
      const run = countRun(line, index, '`');
      const closing = findBacktickClose(line, index + run, run);
      if (closing !== -1) {
        const end = closing + run;
        out += line.slice(index, end);
        index = end;
        continue;
      }
      out += line.slice(index, index + run);
      index += run;
      continue;
    }
    if (char === '[' || (char === '!' && line[index + 1] === '[')) {
      const isImage = char === '!';
      const open = isImage ? index + 1 : index;
      const link = parseLinkAt(line, open, isImage);
      if (link) {
        const replacement = visit(link);
        if (replacement === null) {
          out += line.slice(index, link.end);
        } else {
          out +=
            line.slice(index, link.destStart) + replacement + line.slice(link.destEnd, link.end);
        }
        index = link.end;
        continue;
      }
    }
    out += char ?? '';
    index += 1;
  }
  return out;
}

function rewriteMarkdown(body: string, visit: (link: ParsedLink) => string | null): string {
  const lines = body.split('\n');
  const output: string[] = [];
  let fence: { char: string; length: number } | null = null;

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      output.push(line);
      if (
        fenceMatch &&
        fenceMatch[1]?.[0] === fence.char &&
        fenceMatch[1].length >= fence.length &&
        /^\s*(?:`{3,}|~{3,})\s*$/.test(line)
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch && fenceMatch[1] !== undefined) {
      fence = { char: fenceMatch[1][0] ?? '`', length: fenceMatch[1].length };
      output.push(line);
      continue;
    }
    output.push(processLine(line, visit));
  }
  return output.join('\n');
}

function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function resolveWithin(baseDir: string, target: string): string | null {
  if (target.startsWith('/')) return null;
  const joined = baseDir === '.' ? target : `${baseDir}/${target}`;
  const normalised = path.posix.normalize(joined);
  if (normalised === '..' || normalised.startsWith('../') || normalised.startsWith('/')) {
    return null;
  }
  return normalised;
}

function encodeRelativePath(relative: string): string {
  return relative
    .split('/')
    .map((segment) => (segment === '..' || segment === '.' ? segment : encodeURIComponent(segment)))
    .join('/');
}

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

export function processLinks(body: string, context: LinkProcessContext): LinkOutcome {
  const outcome: LinkOutcome = {
    body,
    internalFound: 0,
    rewrites: [],
    internalUnresolved: [],
    resolvedRefs: [],
    unresolvedRefs: [],
    skippedCsvRefs: [],
    imageRefCount: 0,
    assetRefCount: 0,
  };
  const pageDir = path.posix.dirname(context.pageSourceRel);
  const outputDir = path.posix.dirname(context.pageOutputRel);

  const visit = (link: ParsedLink): string | null => {
    const destination = link.rawDest.trim();
    if (destination.length === 0) return null;
    if (destination.startsWith('#')) return null;
    if (destination.startsWith('/')) return null;
    if (destination.startsWith('//')) return null;
    if (SCHEME_RE.test(destination)) return null;
    if (destination.includes('${') || destination.includes('{{')) return null;

    const hashIndex = destination.indexOf('#');
    const pathPart = hashIndex === -1 ? destination : destination.slice(0, hashIndex);
    const anchor = hashIndex === -1 ? '' : destination.slice(hashIndex);
    if (pathPart.length === 0) return null;

    const decoded = decodePath(pathPart);
    const resolved = resolveWithin(pageDir, decoded);
    const kind: 'image' | 'asset' = link.isImage ? 'image' : 'asset';

    if (!link.isImage && /\.md$/i.test(decoded)) {
      outcome.internalFound += 1;
      if (resolved === null) {
        outcome.internalUnresolved.push(destination);
        return null;
      }
      const targetOutput = context.pages.get(resolved);
      if (targetOutput === undefined) {
        outcome.internalUnresolved.push(destination);
        return null;
      }
      const relative = path.posix.relative(outputDir, targetOutput);
      const newDestination = encodeRelativePath(relative) + anchor;
      if (newDestination === destination) return null;
      outcome.rewrites.push({ from: destination, to: newDestination });
      return newDestination;
    }

    if (resolved !== null && context.assets.has(resolved)) {
      if (kind === 'image') outcome.imageRefCount += 1;
      else outcome.assetRefCount += 1;
      outcome.resolvedRefs.push({ kind, raw: destination, outputRel: resolved });
      return null;
    }

    if (resolved !== null && context.skipped.has(resolved)) {
      outcome.skippedCsvRefs.push(destination);
      return null;
    }

    if (kind === 'image') outcome.imageRefCount += 1;
    else outcome.assetRefCount += 1;
    outcome.unresolvedRefs.push({ kind, raw: destination });
    return null;
  };

  const rewritten = rewriteMarkdown(body, visit);
  return { ...outcome, body: rewritten };
}
