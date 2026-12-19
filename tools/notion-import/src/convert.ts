import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_TIMEZONE,
  isValidTimeZone,
  parsePageText,
  serialisePage,
  type FrontmatterValues,
} from './header';
import { processLinks, type LinkOutcome } from './links';
import { compareStrings, parseSourceFilename, planOutputs } from './paths';
import { createEmptyReport, reportIsOk, type ImportIssue, type ImportReport } from './report';

export class ConvertInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConvertInputError';
  }
}

export interface ConvertOptions {
  sourceDir: string;
  destDir: string;
  dryRun?: boolean | undefined;
  tz?: string | undefined;
}

interface ParsedPage {
  sourceRel: string;
  id: string | null;
  title: string;
  frontmatter: FrontmatterValues;
  body: string;
}

interface RenderedPage {
  sourceRel: string;
  outputRel: string;
  content: string;
  outcome: LinkOutcome;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function toAbsolute(rootAbs: string, rel: string): string {
  return path.join(rootAbs, ...rel.split('/'));
}

function isInsideOrSame(parentAbs: string, childAbs: string): boolean {
  const relative = path.relative(parentAbs, childAbs);
  if (relative === '') return true;
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function readFileIfExists(filePath: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return null;
    throw error;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stats = await fs.stat(filePath);
    return stats.isFile();
  } catch {
    return false;
  }
}

async function walkFiles(rootAbs: string, errors: ImportIssue[]): Promise<string[]> {
  const files: string[] = [];

  const visit = async (relDir: string): Promise<void> => {
    const absDir = relDir === '' ? rootAbs : toAbsolute(rootAbs, relDir);
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch (error) {
      const where = relDir === '' ? '.' : relDir;
      errors.push({ message: `cannot read directory ${where}: ${errorMessage(error)}` });
      return;
    }
    for (const entry of entries) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        await visit(rel);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  };

  await visit('');
  files.sort(compareStrings);
  return files;
}

function extensionOf(rel: string): string {
  return path.posix.extname(rel).toLowerCase();
}

export async function convertExport(options: ConvertOptions): Promise<ImportReport> {
  const sourceAbs = path.resolve(options.sourceDir);
  const destAbs = path.resolve(options.destDir);
  const dryRun = options.dryRun === true;
  const timezone = options.tz ?? DEFAULT_TIMEZONE;

  if (!isValidTimeZone(timezone)) {
    throw new ConvertInputError(`invalid timezone: ${timezone}`);
  }

  let sourceStats;
  try {
    sourceStats = await fs.stat(sourceAbs);
  } catch {
    throw new ConvertInputError(`source directory not found: ${sourceAbs}`);
  }
  if (!sourceStats.isDirectory()) {
    throw new ConvertInputError(`source directory not found: ${sourceAbs}`);
  }
  if (isInsideOrSame(sourceAbs, destAbs)) {
    throw new ConvertInputError('destination must be outside the source directory');
  }

  const report = createEmptyReport({ dryRun, source: sourceAbs, dest: destAbs, timezone });

  const allFiles = await walkFiles(sourceAbs, report.errors);
  const markdownFiles: string[] = [];
  const csvFiles: string[] = [];
  const assetFiles: string[] = [];
  for (const rel of allFiles) {
    const extension = extensionOf(rel);
    if (extension === '.md') markdownFiles.push(rel);
    else if (extension === '.csv') csvFiles.push(rel);
    else assetFiles.push(rel);
  }
  report.pages.read = markdownFiles.length;
  report.assets.read = assetFiles.length;
  report.csv.skipped = csvFiles.length;
  report.csv.files = csvFiles;

  const pages: ParsedPage[] = [];
  for (const rel of markdownFiles) {
    try {
      const raw = await fs.readFile(toAbsolute(sourceAbs, rel), 'utf8');
      const parts = parseSourceFilename(rel);
      const parsed = parsePageText(raw, { fallbackTitle: parts.title, timeZone: timezone });
      pages.push({
        sourceRel: rel,
        id: parts.id,
        title: parsed.title,
        frontmatter: parsed.frontmatter,
        body: parsed.body,
      });
      for (const warning of parsed.warnings) {
        report.warnings.push({ page: rel, message: warning });
      }
    } catch (error) {
      report.errors.push({ page: rel, message: errorMessage(error) });
    }
  }

  const plan = planOutputs(
    pages.map((page) => ({ sourceRel: page.sourceRel, title: page.title, id: page.id })),
  );
  report.collisions = plan.collisions;
  report.untitledRenames = plan.untitledRenames;

  const assetSet = new Set(assetFiles);
  const skippedSet = new Set(csvFiles);

  const renderedPages: RenderedPage[] = [];
  for (const page of pages) {
    const outputRel = plan.outputs.get(page.sourceRel);
    if (outputRel === undefined) {
      report.errors.push({ page: page.sourceRel, message: 'missing output path' });
      continue;
    }
    const outcome = processLinks(page.body, {
      pageSourceRel: page.sourceRel,
      pageOutputRel: outputRel,
      pages: plan.outputs,
      assets: assetSet,
      skipped: skippedSet,
    });
    const content = serialisePage(page.frontmatter, outcome.body);
    renderedPages.push({ sourceRel: page.sourceRel, outputRel, content, outcome });
  }

  for (const rel of assetFiles) {
    try {
      const sourceBuffer = await fs.readFile(toAbsolute(sourceAbs, rel));
      const destPath = toAbsolute(destAbs, rel);
      const existing = await readFileIfExists(destPath);
      if (existing !== null && existing.equals(sourceBuffer)) {
        report.assets.unchanged += 1;
        report.assets.verified += 1;
        continue;
      }
      if (dryRun) {
        report.assets.pending += 1;
        continue;
      }
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, sourceBuffer);
      report.assets.copied += 1;
      const writtenStats = await fs.stat(destPath);
      if (writtenStats.size !== sourceBuffer.byteLength) {
        report.errors.push({
          page: rel,
          message: `asset size mismatch after copy (expected ${sourceBuffer.byteLength}, got ${writtenStats.size})`,
        });
      } else {
        report.assets.verified += 1;
      }
    } catch (error) {
      report.errors.push({ page: rel, message: errorMessage(error) });
    }
  }

  for (const page of renderedPages) {
    try {
      const destPath = toAbsolute(destAbs, page.outputRel);
      const contentBuffer = Buffer.from(page.content, 'utf8');
      const existing = await readFileIfExists(destPath);
      if (existing !== null && existing.equals(contentBuffer)) {
        report.pages.unchanged += 1;
        continue;
      }
      if (dryRun) {
        report.pages.pending += 1;
        continue;
      }
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, contentBuffer);
      report.pages.written += 1;
    } catch (error) {
      report.errors.push({ page: page.sourceRel, message: errorMessage(error) });
    }
  }

  const links = report.links;
  for (const page of renderedPages) {
    const outcome = page.outcome;
    links.internal.found += outcome.internalFound;
    for (const rewrite of outcome.rewrites) {
      links.rewrites.push({ page: page.sourceRel, from: rewrite.from, to: rewrite.to });
    }
    for (const target of outcome.internalUnresolved) {
      links.internal.unresolved.push({ page: page.sourceRel, target });
    }
    for (const target of outcome.skippedCsvRefs) {
      links.skippedCsv.push({ page: page.sourceRel, target });
    }

    for (const unresolved of outcome.unresolvedRefs) {
      const bucket = unresolved.kind === 'image' ? links.images : links.assets;
      bucket.checked += 1;
      bucket.unresolved.push({ page: page.sourceRel, target: unresolved.raw });
    }
    for (const resolved of outcome.resolvedRefs) {
      const bucket = resolved.kind === 'image' ? links.images : links.assets;
      bucket.checked += 1;
      const exists = dryRun ? true : await fileExists(toAbsolute(destAbs, resolved.outputRel));
      if (exists) {
        bucket.resolved += 1;
      } else {
        bucket.unresolved.push({ page: page.sourceRel, target: resolved.raw });
      }
    }
  }
  links.internal.rewritten = links.rewrites.length;
  links.verifiedAgainst = dryRun ? 'planned' : 'dest';

  report.ok = reportIsOk(report);
  return report;
}
