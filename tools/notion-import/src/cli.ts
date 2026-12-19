import { promises as fs } from 'node:fs';
import path from 'node:path';
import { convertExport, ConvertInputError } from './convert';
import { formatReport, reportToJson } from './report';

const USAGE = `Usage: notion-import <source-dir> <dest-dir> [options]

Imports a Notion "Markdown & CSV" export into a plain markdown vault.

Options:
  --dry-run           Report what would change without writing to <dest-dir>
  --tz <zone>         IANA time zone for header dates (default: Asia/Kuala_Lumpur)
  --report <file>     Write the JSON report to <file>
  -h, --help          Show this help
`;

class UsageError extends Error {}

interface CliOptions {
  sourceDir: string;
  destDir: string;
  dryRun: boolean;
  timezone: string | undefined;
  reportPath: string | undefined;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const positional: string[] = [];
  let dryRun = false;
  let timezone: string | undefined;
  let reportPath: string | undefined;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    // pnpm forwards the `--` separator to the script, so accept and ignore it.
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--tz' || arg.startsWith('--tz=')) {
      const value = arg === '--tz' ? argv[index + 1] : arg.slice('--tz='.length);
      if (arg === '--tz') index += 1;
      if (value === undefined || value.length === 0) throw new UsageError('--tz requires a value');
      timezone = value;
      continue;
    }
    if (arg === '--report' || arg.startsWith('--report=')) {
      const value = arg === '--report' ? argv[index + 1] : arg.slice('--report='.length);
      if (arg === '--report') index += 1;
      if (value === undefined || value.length === 0) {
        throw new UsageError('--report requires a file path');
      }
      reportPath = value;
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError(`unknown option: ${arg}`);
    positional.push(arg);
  }

  if (help) {
    return {
      sourceDir: '',
      destDir: '',
      dryRun,
      timezone,
      reportPath,
      help,
    };
  }
  if (positional.length !== 2) {
    throw new UsageError('expected <source-dir> and <dest-dir>');
  }
  return {
    sourceDir: positional[0] ?? '',
    destDir: positional[1] ?? '',
    dryRun,
    timezone,
    reportPath,
    help,
  };
}

async function main(): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    const report = await convertExport({
      sourceDir: options.sourceDir,
      destDir: options.destDir,
      dryRun: options.dryRun,
      tz: options.timezone,
    });
    process.stdout.write(`${formatReport(report)}\n`);
    if (options.reportPath !== undefined) {
      const reportFile = path.resolve(options.reportPath);
      await fs.mkdir(path.dirname(reportFile), { recursive: true });
      await fs.writeFile(reportFile, reportToJson(report), 'utf8');
    }
    return report.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof ConvertInputError) {
      process.stderr.write(`error: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

process.exitCode = await main();
