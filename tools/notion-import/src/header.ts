import { Document, isSeq, parseDocument } from 'yaml';

export const DEFAULT_TIMEZONE = 'Asia/Kuala_Lumpur';

export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrontmatterError';
  }
}

export interface FrontmatterValues {
  title: string;
  created: string | undefined;
  updated: string | undefined;
  tags: string[] | undefined;
  webResources: string | undefined;
  properties: Record<string, string> | undefined;
  extra: Array<[string, unknown]>;
}

export interface ParsedPageContent {
  title: string;
  frontmatter: FrontmatterValues;
  body: string;
  warnings: string[];
}

const KNOWN_KEYS = new Set([
  'title',
  'created',
  'updated',
  'tags',
  'source',
  'id',
  'web_resources',
  'properties',
]);

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

const NOTION_DATE_RE =
  /^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?$/;

const DATE_ONLY_RE = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/;

const MONTH_DAY_YEAR_RE = /^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})$/;

const PROPERTY_RE = /^([A-Za-z][A-Za-z0-9 _./()-]*):(?:[ \t]+(.*))?\s*$/;

const STRICT_PROPERTY_RE = /^[A-Z][A-Za-z0-9 _/-]{0,40}:\s+\S/;

const wallClockFormatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = wallClockFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    wallClockFormatters.set(timeZone, formatter);
  }
  return formatter;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClockAt(instantMs: number, timeZone: string): WallClock {
  const parts = formatterFor(timeZone).formatToParts(new Date(instantMs));
  const read = (type: string): number => {
    const part = parts.find((candidate) => candidate.type === type);
    return part ? Number(part.value) : 0;
  };
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

function offsetMinutesAt(instantMs: number, timeZone: string): number {
  const clock = wallClockAt(instantMs, timeZone);
  const asUtc = Date.UTC(
    clock.year,
    clock.month - 1,
    clock.day,
    clock.hour,
    clock.minute,
    clock.second,
  );
  return Math.round((asUtc - instantMs) / 60_000);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function formatZonedTimestamp(parts: WallClockParts, timeZone: string): string | null {
  const { year, month, day, hour, minute, second } = parts;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (year < 1000 || year > 9999) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let offset = offsetMinutesAt(localAsUtc, timeZone);
  let instant = localAsUtc - offset * 60_000;
  const adjustedOffset = offsetMinutesAt(instant, timeZone);
  if (adjustedOffset !== offset) {
    offset = adjustedOffset;
    instant = localAsUtc - offset * 60_000;
  }

  const check = wallClockAt(instant, timeZone);
  if (
    check.year !== year ||
    check.month !== month ||
    check.day !== day ||
    check.hour !== hour ||
    check.minute !== minute ||
    check.second !== second
  ) {
    // Nonexistent wall-clock time (e.g. inside a DST spring-forward gap).
    return null;
  }

  const sign = offset >= 0 ? '+' : '-';
  const absolute = Math.abs(offset);
  const offsetText = `${sign}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${offsetText}`;
}

/**
 * Converts a Notion date ("January 24, 2025 1:36 PM", or a date-only value such as
 * "2025/07/12", interpreted as wall-clock time in the given IANA time zone) into an ISO 8601
 * timestamp carrying that zone's offset. Returns null for malformed or calendar-invalid dates.
 */
export function parseNotionDateTime(raw: string, timeZone: string): string | null {
  if (!isValidTimeZone(timeZone)) return null;
  const trimmed = raw.trim();

  const match = NOTION_DATE_RE.exec(trimmed);
  if (match) {
    const month = MONTHS[(match[1] ?? '').toLowerCase()];
    const day = Number(match[2]);
    const year = Number(match[3]);
    let hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    const meridiem = match[7]?.toLowerCase();

    if (month === undefined) return null;
    if (meridiem !== undefined) {
      if (hour < 1 || hour > 12) return null;
      hour = hour % 12;
      if (meridiem === 'pm') hour += 12;
    }
    return formatZonedTimestamp({ year, month, day, hour, minute, second }, timeZone);
  }

  const monthDayYear = MONTH_DAY_YEAR_RE.exec(trimmed);
  if (monthDayYear) {
    const month = MONTHS[(monthDayYear[1] ?? '').toLowerCase()];
    if (month === undefined) return null;
    return formatZonedTimestamp(
      {
        year: Number(monthDayYear[3]),
        month,
        day: Number(monthDayYear[2]),
        hour: 0,
        minute: 0,
        second: 0,
      },
      timeZone,
    );
  }

  const dateOnly = DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    return formatZonedTimestamp(
      {
        year: Number(dateOnly[1]),
        month: Number(dateOnly[2]),
        day: Number(dateOnly[3]),
        hour: 0,
        minute: 0,
        second: 0,
      },
      timeZone,
    );
  }

  return null;
}

function normaliseText(text: string): string {
  let out = text;
  if (out.charCodeAt(0) === 0xfeff) out = out.slice(1);
  return out.replace(/\r\n?/g, '\n');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ExistingFrontmatter {
  data: Record<string, unknown>;
  rest: string;
  hasFrontmatter: boolean;
}

function extractExistingFrontmatter(text: string): ExistingFrontmatter {
  const lines = text.split('\n');
  if ((lines[0] ?? '').trimEnd() !== '---') {
    return { data: {}, rest: text, hasFrontmatter: false };
  }

  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trimEnd();
    if (line === '---' || line === '...') {
      closing = index;
      break;
    }
  }
  if (closing === -1) return { data: {}, rest: text, hasFrontmatter: false };

  const yamlText = lines.slice(1, closing).join('\n');
  const document = parseDocument(yamlText, { uniqueKeys: true });
  if (document.errors.length > 0) {
    const line = document.errors[0]?.linePos?.[0]?.line;
    throw new FrontmatterError(
      line === undefined ? 'invalid YAML frontmatter' : `invalid YAML frontmatter (line ${line})`,
    );
  }
  const parsed: unknown = document.toJS();
  let data: Record<string, unknown> = {};
  if (parsed !== null && parsed !== undefined) {
    if (!isPlainRecord(parsed)) throw new FrontmatterError('frontmatter must be a YAML mapping');
    data = parsed;
  }
  return { data, rest: lines.slice(closing + 1).join('\n'), hasFrontmatter: true };
}

interface HeaderProperty {
  key: string;
  value: string;
}

interface HeaderExtraction {
  title: string | null;
  properties: HeaderProperty[];
  body: string;
}

function isBlankLine(line: string | undefined): boolean {
  return line === undefined || line.trim() === '';
}

function isMarkdownContentLine(line: string): boolean {
  return /^(?:#|-|\*|\d+\.|>|\||`|\[|!)/.test(line);
}

interface PropertyBlockScan {
  items: HeaderProperty[];
  end: number;
}

function scanStrictPropertyBlock(lines: string[], start: number): PropertyBlockScan | null {
  const items: HeaderProperty[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (isBlankLine(line)) break;
    if (isMarkdownContentLine(line)) break;
    if (!STRICT_PROPERTY_RE.test(line)) break;
    const colon = line.indexOf(':');
    items.push({ key: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
    index += 1;
  }
  return items.length > 0 ? { items, end: index } : null;
}

interface BlockStripResult {
  items: HeaderProperty[];
  lines: string[];
}

/**
 * Removes leading custom `Key: value` property blocks (not standard Notion headers). With
 * `allowHeading`, a block immediately after an opening H1 (one optional blank line between the
 * heading and the block) is removed while the heading itself stays in the body.
 */
function stripStrictPropertyBlocks(lines: string[], allowHeading: boolean): BlockStripResult {
  let current = [...lines];
  const items: HeaderProperty[] = [];
  let headingIndex = -1;
  if (allowHeading) {
    const first = current.findIndex((line) => !isBlankLine(line));
    if (first >= 0 && /^#\s+(.+?)\s*$/.test(current[first] ?? '')) headingIndex = first;
  }

  for (;;) {
    const first = current.findIndex((line) => !isBlankLine(line));
    if (first === -1) break;

    let start = -1;
    if (headingIndex >= 0 && first === headingIndex) {
      start = headingIndex + 1;
      if (isBlankLine(current[start])) start += 1;
    } else {
      start = first;
    }
    if (start >= current.length) break;

    const scan = scanStrictPropertyBlock(current, start);
    if (scan === null) break;

    let stop = scan.end;
    if (isBlankLine(current[stop])) stop += 1;
    const remaining = [...current.slice(0, start), ...current.slice(stop)];
    if (remaining.every((line) => isBlankLine(line))) break;

    items.push(...scan.items);
    current = remaining;
  }

  return { items, lines: current };
}

function extractHeader(text: string): HeaderExtraction {
  const lines = text.split('\n');
  const first = lines.findIndex((line) => !isBlankLine(line));
  const titleMatch = first >= 0 ? /^#\s+(.+?)\s*$/.exec(lines[first] ?? '') : null;

  if (titleMatch) {
    let index = first + 1;
    if (lines[index] === '') index += 1;

    const properties: HeaderProperty[] = [];
    let hasNotionMetadata = false;
    while (index < lines.length) {
      const line = lines[index] ?? '';
      if (line === '') break;
      const match = PROPERTY_RE.exec(line);
      if (!match) break;
      const key = (match[1] ?? '').trim();
      const value = (match[2] ?? '').trim();
      const lower = key.toLowerCase();
      if (lower === 'created time' || lower === 'last edited time' || lower === 'tags') {
        hasNotionMetadata = true;
      }
      properties.push({ key, value });
      index += 1;
    }

    if (hasNotionMetadata) {
      if (lines[index] === '') index += 1;
      const extra = stripStrictPropertyBlocks(lines.slice(index), false);
      return {
        title: (titleMatch[1] ?? '').trim(),
        properties: [...properties, ...extra.items],
        body: extra.lines.join('\n'),
      };
    }
  }

  // No standard Notion header: still move a leading block of custom `Key: value` property lines
  // into frontmatter, keeping the page title from the filename and any opening heading in the
  // body so existing output paths stay stable.
  const stripped = stripStrictPropertyBlocks(lines, true);
  return { title: null, properties: stripped.items, body: stripped.lines.join('\n') };
}

function readString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readTags(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (typeof item === 'number' || typeof item === 'boolean') return String(item);
        return '';
      })
      .filter((item) => item.length > 0);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return undefined;
}

function readStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') result[key] = item;
    else if (typeof item === 'number' || typeof item === 'boolean') result[key] = String(item);
  }
  return result;
}

function parseTags(raw: string): string[] {
  return raw
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

export interface ParsePageOptions {
  fallbackTitle: string;
  timeZone: string;
}

export function parsePageText(rawText: string, options: ParsePageOptions): ParsedPageContent {
  const text = normaliseText(rawText);
  const existing = extractExistingFrontmatter(text);
  let rest = existing.rest;
  if (existing.hasFrontmatter && rest.startsWith('\n')) rest = rest.slice(1);
  const header = extractHeader(rest);
  const warnings: string[] = [];

  let headerCreatedRaw: string | null = null;
  let headerUpdatedRaw: string | null = null;
  let headerTags: string[] | null = null;
  let headerWebResources: string | null = null;
  let blockCreatedRaw: string | null = null;
  let blockUpdatedRaw: string | null = null;
  let blockDateRaw: string | null = null;
  const headerProperties: Record<string, string> = {};

  for (const property of header.properties) {
    const lower = property.key.toLowerCase();
    if (lower === 'created time') headerCreatedRaw = property.value;
    else if (lower === 'last edited time') headerUpdatedRaw = property.value;
    else if (lower === 'tags') headerTags = parseTags(property.value);
    else if (lower === 'web resources') headerWebResources = property.value;
    else if (lower === 'created') blockCreatedRaw = property.value;
    else if (lower === 'last edited') blockUpdatedRaw = property.value;
    else if (lower === 'date') blockDateRaw = property.value;
    else headerProperties[property.key] = property.value;
  }

  let headerCreated: string | undefined;
  if (headerCreatedRaw !== null) {
    const parsed = parseNotionDateTime(headerCreatedRaw, options.timeZone);
    if (parsed === null) warnings.push('invalid "Created time" header date; field skipped');
    else headerCreated = parsed;
  }

  let headerUpdated: string | undefined;
  if (headerUpdatedRaw !== null) {
    const parsed = parseNotionDateTime(headerUpdatedRaw, options.timeZone);
    if (parsed === null) warnings.push('invalid "Last edited time" header date; field skipped');
    else headerUpdated = parsed;
  }

  let blockCreated: string | undefined;
  if (blockCreatedRaw !== null) {
    const parsed = parseNotionDateTime(blockCreatedRaw, options.timeZone);
    if (parsed === null) warnings.push('invalid "Created" property date; field skipped');
    else blockCreated = parsed;
  }

  let blockUpdated: string | undefined;
  if (blockUpdatedRaw !== null) {
    const parsed = parseNotionDateTime(blockUpdatedRaw, options.timeZone);
    if (parsed === null) warnings.push('invalid "Last edited" property date; field skipped');
    else blockUpdated = parsed;
  }

  let blockDate: string | undefined;
  if (blockDateRaw !== null) {
    const parsed = parseNotionDateTime(blockDateRaw, options.timeZone);
    if (parsed === null) warnings.push('invalid "Date" property date; field skipped');
    else blockDate = parsed;
  }

  const headerTitle = header.title !== null ? readString(header.title) : undefined;
  const existingTitle = readString(existing.data.title);
  const title = headerTitle ?? existingTitle ?? readString(options.fallbackTitle) ?? 'Untitled';

  const created = headerCreated ?? readString(existing.data.created) ?? blockCreated ?? blockDate;
  const updated = headerUpdated ?? readString(existing.data.updated) ?? blockUpdated;
  const tags = headerTags ?? readTags(existing.data.tags);
  const webResources = headerWebResources ?? readString(existing.data.web_resources);

  const existingProperties = readStringRecord(existing.data.properties);
  let properties: Record<string, string> | undefined;
  if (existingProperties !== undefined || Object.keys(headerProperties).length > 0) {
    properties = { ...(existingProperties ?? {}), ...headerProperties };
  }

  const extra: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(existing.data)) {
    if (KNOWN_KEYS.has(key)) continue;
    extra.push([key, value]);
  }

  const frontmatter: FrontmatterValues = {
    title,
    created,
    updated,
    tags,
    webResources,
    properties,
    extra,
  };

  return {
    title,
    frontmatter,
    body: header.body.replace(/\n+$/, ''),
    warnings,
  };
}

export function serialisePage(frontmatter: FrontmatterValues, body: string): string {
  const document = new Document();
  document.set('title', frontmatter.title);
  if (frontmatter.created !== undefined) document.set('created', frontmatter.created);
  if (frontmatter.updated !== undefined) document.set('updated', frontmatter.updated);
  if (frontmatter.tags !== undefined) {
    const tagsNode = document.createNode(frontmatter.tags);
    if (isSeq(tagsNode)) tagsNode.flow = true;
    document.set('tags', tagsNode);
  }
  document.set('source', 'notion');
  if (frontmatter.webResources !== undefined) {
    document.set('web_resources', frontmatter.webResources);
  }
  if (frontmatter.properties !== undefined && Object.keys(frontmatter.properties).length > 0) {
    document.set('properties', frontmatter.properties);
  }
  for (const [key, value] of frontmatter.extra) document.set(key, value);

  let yaml = document.toString({ lineWidth: 0, flowCollectionPadding: false });
  if (!yaml.endsWith('\n')) yaml += '\n';

  const trimmedBody = body.replace(/\n+$/, '');
  return trimmedBody.length > 0 ? `---\n${yaml}---\n\n${trimmedBody}\n` : `---\n${yaml}---\n`;
}

export interface MigratePropertyLinesOptions {
  timeZone: string;
}

export interface MigratedPropertyLines {
  content: string;
  changed: boolean;
  /** Frontmatter fields that were added or extended ('created', 'updated', 'properties'). */
  added: string[];
  /** Custom property keys merged into frontmatter `properties`. */
  properties: string[];
  warnings: string[];
}

function locateFrontmatterClosing(lines: string[]): number | null {
  if ((lines[0] ?? '').trimEnd() !== '---') return null;
  for (let index = 1; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trimEnd();
    if (line === '---' || line === '...') return index;
  }
  return null;
}

function hasFrontmatterValue(frontmatter: Record<string, unknown>, key: string): boolean {
  const value = frontmatter[key];
  if (value === undefined || value === null) return false;
  return !(typeof value === 'string' && value.trim() === '');
}

/**
 * Applies the custom-property cleanup to an existing note document: a leading custom
 * `Key: value` block (after the opening heading, or at the start of the body) is removed from
 * the body, and its properties/dates are merged into the existing frontmatter. Existing
 * frontmatter keys (including `id`/`title`) are preserved, and `properties`/`created`/`updated`
 * are only filled when absent. Returns the original text unchanged when there is no block.
 */
export function migratePropertyLines(
  rawText: string,
  options: MigratePropertyLinesOptions,
): MigratedPropertyLines {
  const text = normaliseText(rawText);
  const lines = text.split('\n');
  const closing = locateFrontmatterClosing(lines);

  let data: Record<string, unknown> = {};
  let document: Document | null = null;
  let bodyStart = 0;
  if (closing !== null) {
    const yamlText = lines.slice(1, closing).join('\n');
    const parsedDocument = parseDocument(yamlText, { uniqueKeys: true });
    if (parsedDocument.errors.length > 0) {
      const line = parsedDocument.errors[0]?.linePos?.[0]?.line;
      throw new FrontmatterError(
        line === undefined ? 'invalid YAML frontmatter' : `invalid YAML frontmatter (line ${line})`,
      );
    }
    const parsed: unknown = parsedDocument.toJS();
    if (parsed !== null && parsed !== undefined) {
      if (!isPlainRecord(parsed)) throw new FrontmatterError('frontmatter must be a YAML mapping');
      data = parsed;
    }
    document = parsedDocument;
    bodyStart = closing + 1;
  }

  const stripped = stripStrictPropertyBlocks(lines.slice(bodyStart), true);
  if (stripped.items.length === 0) {
    return { content: rawText, changed: false, added: [], properties: [], warnings: [] };
  }

  const warnings: string[] = [];
  let createdCandidate: string | undefined;
  let updatedCandidate: string | undefined;
  let dateCandidate: string | undefined;
  const movedProperties: Array<[string, string]> = [];

  for (const item of stripped.items) {
    const lower = item.key.toLowerCase();
    if (lower === 'created' || lower === 'last edited' || lower === 'date') {
      const parsed = parseNotionDateTime(item.value, options.timeZone);
      if (parsed === null) {
        warnings.push(`invalid "${item.key}" property date; field skipped`);
        continue;
      }
      if (lower === 'created') {
        if (createdCandidate === undefined) createdCandidate = parsed;
      } else if (lower === 'last edited') {
        if (updatedCandidate === undefined) updatedCandidate = parsed;
      } else if (dateCandidate === undefined) {
        dateCandidate = parsed;
      }
      continue;
    }
    movedProperties.push([item.key, item.value]);
  }

  const next: Record<string, unknown> = { ...data };
  const added: string[] = [];
  const addedProperties: string[] = [];

  if (!hasFrontmatterValue(next, 'created')) {
    const created = createdCandidate ?? dateCandidate;
    if (created !== undefined) {
      next.created = created;
      added.push('created');
    }
  }
  if (!hasFrontmatterValue(next, 'updated') && updatedCandidate !== undefined) {
    next.updated = updatedCandidate;
    added.push('updated');
  }

  if (movedProperties.length > 0) {
    const existingProperties = next.properties;
    const merged: Record<string, unknown> = isPlainRecord(existingProperties)
      ? { ...existingProperties }
      : {};
    for (const [key, value] of movedProperties) {
      if (merged[key] === undefined) {
        merged[key] = value;
        addedProperties.push(key);
      }
    }
    if (addedProperties.length > 0) {
      next.properties = merged;
      added.push('properties');
    }
  }

  let yamlWithNewline: string;
  if (added.length === 0 && closing !== null) {
    yamlWithNewline = `${lines.slice(1, closing).join('\n')}\n`;
  } else {
    const outputDocument = document ?? new Document();
    if (document === null) {
      for (const key of ['title', 'created', 'updated', 'tags', 'source', 'web_resources']) {
        if (next[key] !== undefined) outputDocument.set(key, next[key]);
      }
    } else {
      if (added.includes('created')) outputDocument.set('created', next.created);
      if (added.includes('updated')) outputDocument.set('updated', next.updated);
      if (added.includes('properties')) outputDocument.set('properties', next.properties);
    }
    if (document === null && next.properties !== undefined) {
      outputDocument.set('properties', next.properties);
    }
    for (const [key, value] of Object.entries(next)) {
      if (!outputDocument.has(key)) outputDocument.set(key, value);
    }
    yamlWithNewline = outputDocument.toString({ lineWidth: 0, flowCollectionPadding: false });
    if (!yamlWithNewline.endsWith('\n')) yamlWithNewline += '\n';
  }

  let content: string;
  if (closing !== null) {
    const opening = lines[0] ?? '---';
    const closingLine = lines[closing] ?? '---';
    content = `${opening}\n${yamlWithNewline}${closingLine}\n${stripped.lines.join('\n')}`;
  } else if (added.length === 0) {
    content = stripped.lines.join('\n');
  } else {
    content = `---\n${yamlWithNewline}---\n${stripped.lines.join('\n')}`;
  }

  return {
    content,
    changed: content !== rawText,
    added,
    properties: addedProperties,
    warnings,
  };
}
