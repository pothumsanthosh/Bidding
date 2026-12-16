export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const TOKEN_KEY = 'ah_auth_token';

export function getAuthToken(): string | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      return window.localStorage.getItem(TOKEN_KEY);
    }
  } catch {
    // ignore
  }
  return null;
}

export function setAuthToken(token: string | null): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      if (token) {
        window.localStorage.setItem(TOKEN_KEY, token);
      } else {
        window.localStorage.removeItem(TOKEN_KEY);
      }
    }
  } catch {
    // ignore
  }
}

type ConnectionListener = (online: boolean) => void;
const connectionListeners = new Set<ConnectionListener>();

export function onApiConnectivity(listener: ConnectionListener) {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

function notifyConnectivity(online: boolean) {
  for (const listener of connectionListeners) {
    listener(online);
  }
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL ?? '').trim().replace(/\/+$/, '');

export function resolveApiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

export function resolveWsUrl(pathWithQuery: string): string {
  const token = getAuthToken();
  const separator = pathWithQuery.includes('?') ? '&' : '?';
  const authSuffix =
    token && !pathWithQuery.includes('token=')
      ? `${separator}token=${encodeURIComponent(token)}`
      : '';
  const target = `${pathWithQuery}${authSuffix}`;

  if (WS_BASE_URL) {
    return `${WS_BASE_URL}${target}`;
  }
  if (API_BASE_URL) {
    const wsOrigin = API_BASE_URL.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return `${wsOrigin}${target}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${target}`;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { idempotencyKey?: string } = {},
): Promise<T> {
  const token = getAuthToken();
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.idempotencyKey) {
    headers.set('X-Idempotency-Key', options.idempotencyKey);
  }

  let response: Response;
  try {
    response = await fetch(resolveApiUrl(path), { ...options, headers });
    notifyConnectivity(true);
  } catch (err) {
    notifyConnectivity(false);
    throw new ApiError(
      err instanceof Error ? err.message : 'Network connection unavailable',
      0,
    );
  }

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
    }
  }

  if (!response.ok) {
    throw new ApiError(
      (typeof parsed.error === 'string' && parsed.error) || `Request failed (${response.status})`,
      response.status,
    );
  }

  return parsed as T;
}
