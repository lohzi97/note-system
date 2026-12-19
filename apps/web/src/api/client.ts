import { Asset, BootstrapResponse, HealthResponse } from '@notes/protocol';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/** ws:// or wss:// URL of the sync endpoint for an http(s) server base URL. */
export function websocketUrl(baseUrl: string): string {
  const url = new URL(`${normalizeBaseUrl(baseUrl)}/ws`);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/** Percent-encodes each path segment (leaving `/` separators intact). */
export function encodeAssetPath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export interface NotesClient {
  readonly baseUrl: string;
  readonly token: string;
  health(): Promise<HealthResponse>;
  bootstrap(since?: number): Promise<BootstrapResponse>;
  uploadAsset(file: File, path?: string): Promise<Asset>;
  assetUrl(path: string, hash?: string): string;
  fetchAsset(path: string, hash?: string): Promise<Blob>;
  wsUrl(): string;
}

export interface ClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

async function failure(response: Response): Promise<ApiError> {
  let message = `HTTP ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error?: unknown }).error === 'string'
    ) {
      message = (body as { error: string }).error;
    }
  } catch {
    // Non-JSON error body: keep the status line.
  }
  return new ApiError(response.status, message);
}

export function createClient(options: ClientOptions): NotesClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const authHeaders = (): Record<string, string> => ({
    Authorization: `Bearer ${options.token}`,
  });

  const getJson = async (path: string, auth: boolean): Promise<Response> => {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: 'GET',
      ...(auth ? { headers: authHeaders() } : {}),
    });
    if (!response.ok) throw await failure(response);
    return response;
  };

  const assetUrl = (path: string, hash?: string): string => {
    const query = hash !== undefined && hash !== '' ? `?v=${encodeURIComponent(hash)}` : '';
    return `${baseUrl}/api/v1/assets/${encodeAssetPath(path)}${query}`;
  };

  return {
    baseUrl,
    token: options.token,
    wsUrl: () => websocketUrl(baseUrl),

    async health(): Promise<HealthResponse> {
      const response = await getJson('/api/v1/health', true);
      return HealthResponse.parse(await response.json());
    },

    async bootstrap(since?: number): Promise<BootstrapResponse> {
      const query = since === undefined ? '' : `?since=${since}`;
      const response = await getJson(`/api/v1/bootstrap${query}`, true);
      return BootstrapResponse.parse(await response.json());
    },

    async uploadAsset(file: File, path?: string): Promise<Asset> {
      const form = new FormData();
      form.append('file', file, file.name || 'upload');
      if (path !== undefined) form.append('path', path);
      const response = await fetchImpl(`${baseUrl}/api/v1/assets`, {
        method: 'POST',
        headers: authHeaders(),
        body: form,
      });
      if (!response.ok) throw await failure(response);
      return Asset.parse(await response.json());
    },

    assetUrl,

    async fetchAsset(path: string, hash?: string): Promise<Blob> {
      const response = await fetchImpl(assetUrl(path, hash), {
        method: 'GET',
        headers: authHeaders(),
      });
      if (!response.ok) throw await failure(response);
      return response.blob();
    },
  };
}
