import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

const isoDateTime = z.iso.datetime({ offset: true });

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/i, 'must be a 64-character hex sha-256 digest');

export const RelativePath = z
  .string()
  .min(1)
  .refine((value) => !value.startsWith('/'), 'must be a relative path')
  .refine((value) => !value.includes('\\'), 'must use POSIX path separators')
  .refine(
    (value) =>
      value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
    'must not contain empty, "." or ".." segments',
  )
  .refine(
    (value) => value.split('/').every((segment) => new TextEncoder().encode(segment).length <= 255),
    'path segments must be at most 255 bytes',
  );

export const Frontmatter = z.object({
  id: z.uuid().optional(),
  title: z.string().optional(),
  created: isoDateTime.optional(),
  updated: isoDateTime.optional(),
  tags: z.array(z.string()).optional(),
  source: z.string().optional(),
});
export type Frontmatter = z.infer<typeof Frontmatter>;

export const NoteSummary = z.object({
  id: z.uuid(),
  path: RelativePath,
  title: z.string(),
  rev: z.number().int().nonnegative(),
  hash: sha256Hex,
  size: z.number().int().nonnegative(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
  deletedAt: isoDateTime.nullable(),
});
export type NoteSummary = z.infer<typeof NoteSummary>;

export const Note = NoteSummary.extend({
  content: z.string(),
});
export type Note = z.infer<typeof Note>;

export const Asset = z.object({
  id: z.uuid(),
  path: RelativePath,
  hash: sha256Hex,
  size: z.number().int().nonnegative(),
  mime: z.string().min(1),
});
export type Asset = z.infer<typeof Asset>;

// WebSocket client -> server

export const AuthMessage = z.object({
  t: z.literal('auth'),
  token: z.string().min(1),
});
export type AuthMessage = z.infer<typeof AuthMessage>;

export const SubscribeMessage = z.object({
  t: z.literal('sub'),
  since: z.number().int().nonnegative(),
});
export type SubscribeMessage = z.infer<typeof SubscribeMessage>;
// There is no subscribe acknowledgement. The replay is sent before any later frame the server
// processes on this socket, so a client that needs a barrier can send `{ t: 'ping' }` right after
// `sub` and wait for the `pong`. After `resync` the session stays live: call `/api/v1/bootstrap`
// and re-subscribe with the new cursor (duplicate changes are harmless).

export const PutMessage = z.object({
  t: z.literal('put'),
  note: z.object({
    id: z.uuid(),
    path: RelativePath,
    content: z.string(),
    baseRev: z.number().int().nonnegative(),
    hash: sha256Hex,
  }),
});
export type PutMessage = z.infer<typeof PutMessage>;

export const DeleteMessage = z.object({
  t: z.literal('delete'),
  id: z.uuid(),
  baseRev: z.number().int().nonnegative(),
});
export type DeleteMessage = z.infer<typeof DeleteMessage>;

export const PingMessage = z.object({
  t: z.literal('ping'),
});
export type PingMessage = z.infer<typeof PingMessage>;

export const ClientMessage = z.discriminatedUnion('t', [
  AuthMessage,
  SubscribeMessage,
  PutMessage,
  DeleteMessage,
  PingMessage,
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

// WebSocket server -> client

export const AuthOkMessage = z.object({
  t: z.literal('auth_ok'),
});
export type AuthOkMessage = z.infer<typeof AuthOkMessage>;

export const AuthErrorMessage = z.object({
  t: z.literal('auth_error'),
  message: z.string(),
});
export type AuthErrorMessage = z.infer<typeof AuthErrorMessage>;

export const AckMessage = z.object({
  t: z.literal('ack'),
  id: z.uuid(),
  rev: z.number().int().nonnegative(),
  hash: sha256Hex,
  // Present only when the server rewrote the content (e.g. it inserted a missing frontmatter id).
  content: z.string().optional(),
});
export type AckMessage = z.infer<typeof AckMessage>;

export const ErrorMessage = z.object({
  t: z.literal('error'),
  id: z.uuid().optional(),
  message: z.string(),
});
export type ErrorMessage = z.infer<typeof ErrorMessage>;

export const ConflictMessage = z.object({
  t: z.literal('conflict'),
  id: z.uuid(),
  rev: z.number().int().nonnegative(),
  serverNote: Note,
  conflict: z.object({
    id: z.uuid(),
    path: RelativePath,
  }),
});
export type ConflictMessage = z.infer<typeof ConflictMessage>;

export const ChangeMessage = z.object({
  t: z.literal('change'),
  note: Note,
});
export type ChangeMessage = z.infer<typeof ChangeMessage>;

export const AssetMessage = z.object({
  t: z.literal('asset'),
  asset: Asset,
});
export type AssetMessage = z.infer<typeof AssetMessage>;

export const ResyncMessage = z.object({
  t: z.literal('resync'),
});
export type ResyncMessage = z.infer<typeof ResyncMessage>;

export const PongMessage = z.object({
  t: z.literal('pong'),
});
export type PongMessage = z.infer<typeof PongMessage>;

export const ServerMessage = z.discriminatedUnion('t', [
  AuthOkMessage,
  AuthErrorMessage,
  AckMessage,
  ErrorMessage,
  ConflictMessage,
  ChangeMessage,
  AssetMessage,
  ResyncMessage,
  PongMessage,
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

export const BootstrapResponse = z.object({
  serverRev: z.number().int().nonnegative(),
  // True when the server answered with a full snapshot because `since` was out of range.
  reset: z.boolean().optional(),
  notes: z.array(Note),
  tombstones: z.array(NoteSummary),
  assets: z.array(Asset),
});
export type BootstrapResponse = z.infer<typeof BootstrapResponse>;

export const HealthResponse = z.object({
  status: z.literal('ok'),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export function isClientMessage(value: unknown): value is ClientMessage {
  return ClientMessage.safeParse(value).success;
}

export function isServerMessage(value: unknown): value is ServerMessage {
  return ServerMessage.safeParse(value).success;
}
