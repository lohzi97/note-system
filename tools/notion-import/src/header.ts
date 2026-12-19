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

const PROPERTY_RE = /^([A-Za-z][A-Za-z0-9 _./()-]*):(?:[ \t]+(.*))?\s*$/;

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

/**
 * Converts a Notion header date ("January 24, 2025 1:36 PM", interpreted as wall-clock time in
 * the given IANA time zone) into an ISO 8601 timestamp carrying that zone's offset.
 * Returns null for malformed or calendar-invalid dates.
 */
export function parseNotionDateTime(raw: string, timeZone: string): string | null {
  if (!isValidTimeZone(timeZone)) return null;
  const match = NOTION_DATE_RE.exec(raw.trim());
  if (!match) return null;

  const month = MONTHS[(match[1] ?? '').toLowerCase()];
  const day = Number(match[2]);
  const year = Number(match[3]);
  let hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const meridiem = match[7]?.toLowerCase();

  if (month === undefined || year < 1000 || year > 9999) return null;
  if (day < 1 || day > 31) return null;
  if (minute > 59 || second > 59) return null;

  if (meridiem !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12;
    if (meridiem === 'pm') hour += 12;
  } else if (hour > 23) {
    return null;
  }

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
}

function extractExistingFrontmatter(text: string): ExistingFrontmatter {
  const lines = text.split('\n');
  if ((lines[0] ?? '').trimEnd() !== '---') return { data: {}, rest: text };

  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trimEnd();
    if (line === '---' || line === '...') {
      closing = index;
      break;
    }
  }
  if (closing === -1) return { data: {}, rest: text };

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
  return { data, rest: lines.slice(closing + 1).join('\n') };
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

function extractHeader(text: string): HeaderExtraction {
  const lines = text.split('\n');
  const firstLine = lines[0] ?? '';
  const titleMatch = /^#\s+(.+?)\s*$/.exec(firstLine);
  if (!titleMatch) return { title: null, properties: [], body: text };

  let index = 1;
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

  // Without any recognised Notion metadata line the block is ordinary page content, so the
  // whole file stays in the body and the title comes from the filename.
  if (!hasNotionMetadata) return { title: null, properties: [], body: text };

  if (lines[index] === '') index += 1;
  return { title: (titleMatch[1] ?? '').trim(), properties, body: lines.slice(index).join('\n') };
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
  const header = extractHeader(existing.rest);
  const warnings: string[] = [];

  let headerCreatedRaw: string | null = null;
  let headerUpdatedRaw: string | null = null;
  let headerTags: string[] | null = null;
  let headerWebResources: string | null = null;
  const headerProperties: Record<string, string> = {};

  for (const property of header.properties) {
    const lower = property.key.toLowerCase();
    if (lower === 'created time') headerCreatedRaw = property.value;
    else if (lower === 'last edited time') headerUpdatedRaw = property.value;
    else if (lower === 'tags') headerTags = parseTags(property.value);
    else if (lower === 'web resources') headerWebResources = property.value;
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

  const headerTitle = header.title !== null ? readString(header.title) : undefined;
  const existingTitle = readString(existing.data.title);
  const title = headerTitle ?? existingTitle ?? readString(options.fallbackTitle) ?? 'Untitled';

  const created = headerCreated ?? readString(existing.data.created);
  const updated = headerUpdated ?? readString(existing.data.updated);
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
