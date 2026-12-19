import type { Collision, UntitledRename } from './paths';

export interface LinkIssue {
  page: string;
  target: string;
}

export interface LinkRewriteEntry {
  page: string;
  from: string;
  to: string;
}

export interface ImportIssue {
  page?: string;
  message: string;
}

export interface ImportReport {
  ok: boolean;
  dryRun: boolean;
  source: string;
  dest: string;
  timezone: string;
  pages: {
    read: number;
    written: number;
    unchanged: number;
    pending: number;
  };
  assets: {
    read: number;
    copied: number;
    unchanged: number;
    pending: number;
    verified: number;
  };
  csv: {
    skipped: number;
    files: string[];
  };
  links: {
    internal: {
      found: number;
      rewritten: number;
      unresolved: LinkIssue[];
    };
    rewrites: LinkRewriteEntry[];
    images: {
      checked: number;
      resolved: number;
      unresolved: LinkIssue[];
    };
    assets: {
      checked: number;
      resolved: number;
      unresolved: LinkIssue[];
    };
    skippedCsv: LinkIssue[];
    verifiedAgainst: 'planned' | 'dest';
  };
  collisions: Collision[];
  untitledRenames: UntitledRename[];
  warnings: ImportIssue[];
  errors: ImportIssue[];
}

export function createEmptyReport(options: {
  dryRun: boolean;
  source: string;
  dest: string;
  timezone: string;
}): ImportReport {
  return {
    ok: false,
    dryRun: options.dryRun,
    source: options.source,
    dest: options.dest,
    timezone: options.timezone,
    pages: { read: 0, written: 0, unchanged: 0, pending: 0 },
    assets: { read: 0, copied: 0, unchanged: 0, pending: 0, verified: 0 },
    csv: { skipped: 0, files: [] },
    links: {
      internal: { found: 0, rewritten: 0, unresolved: [] },
      rewrites: [],
      images: { checked: 0, resolved: 0, unresolved: [] },
      assets: { checked: 0, resolved: 0, unresolved: [] },
      skippedCsv: [],
      verifiedAgainst: options.dryRun ? 'planned' : 'dest',
    },
    collisions: [],
    untitledRenames: [],
    warnings: [],
    errors: [],
  };
}

export function reportIsOk(report: ImportReport): boolean {
  return (
    report.errors.length === 0 &&
    report.links.images.unresolved.length === 0 &&
    report.links.assets.unresolved.length === 0
  );
}

function tableRow(label: string, values: string[]): string {
  return `  ${label.padEnd(11)}${values.join(' | ')}`;
}

export function formatReport(report: ImportReport): string {
  const mode = report.dryRun ? 'dry run' : 'live';
  const lines: string[] = [];
  lines.push(`Notion import (${mode}) — ${report.ok ? 'OK' : 'FAILED'}`);
  lines.push(
    tableRow('pages', [
      `read ${report.pages.read}`,
      `written ${report.pages.written}`,
      `unchanged ${report.pages.unchanged}`,
      `pending ${report.pages.pending}`,
    ]),
  );
  lines.push(
    tableRow('assets', [
      `read ${report.assets.read}`,
      `copied ${report.assets.copied}`,
      `unchanged ${report.assets.unchanged}`,
      `pending ${report.assets.pending}`,
      `verified ${report.assets.verified}`,
    ]),
  );
  lines.push(tableRow('csv', [`skipped ${report.csv.skipped}`]));
  lines.push(
    tableRow('links', [
      `internal found ${report.links.internal.found}`,
      `rewritten ${report.links.internal.rewritten}`,
      `unresolved ${report.links.internal.unresolved.length}`,
    ]),
  );
  lines.push(
    tableRow('', [
      `image refs ${report.links.images.resolved}/${report.links.images.checked} resolved`,
      `${report.links.images.unresolved.length} unresolved`,
    ]),
  );
  lines.push(
    tableRow('', [
      `asset refs ${report.links.assets.resolved}/${report.links.assets.checked} resolved`,
      `${report.links.assets.unresolved.length} unresolved`,
    ]),
  );
  lines.push(tableRow('', [`csv-target refs ${report.links.skippedCsv.length}`]));
  lines.push(tableRow('collisions', [String(report.collisions.length)]));
  lines.push(tableRow('untitled', [`${report.untitledRenames.length} renamed`]));
  lines.push(tableRow('warnings', [String(report.warnings.length)]));
  lines.push(tableRow('errors', [String(report.errors.length)]));
  lines.push(`  links verified against: ${report.links.verifiedAgainst}`);

  const issues: Array<[string, string]> = [];
  for (const csvFile of report.csv.files) issues.push(['skipped csv', csvFile]);
  for (const item of report.links.internal.unresolved) {
    issues.push(['unresolved link', `${item.page} -> ${item.target}`]);
  }
  for (const item of report.links.images.unresolved) {
    issues.push(['unresolved image', `${item.page} -> ${item.target}`]);
  }
  for (const item of report.links.assets.unresolved) {
    issues.push(['unresolved asset', `${item.page} -> ${item.target}`]);
  }
  for (const item of report.links.skippedCsv) {
    issues.push(['csv-target link', `${item.page} -> ${item.target}`]);
  }
  for (const item of report.errors) {
    issues.push([
      'error',
      item.page === undefined ? item.message : `${item.page}: ${item.message}`,
    ]);
  }
  for (const item of report.warnings) {
    issues.push([
      'warning',
      item.page === undefined ? item.message : `${item.page}: ${item.message}`,
    ]);
  }
  if (issues.length > 0) {
    lines.push('');
    for (const [label, value] of issues) lines.push(`  ${label}: ${value}`);
  }
  return lines.join('\n');
}

export function reportToJson(report: ImportReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}
