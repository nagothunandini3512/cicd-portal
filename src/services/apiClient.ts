export interface ApiError extends Error {
  status?: number;
  detail?: string;
}

const API_BASE_URL = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

let inMemoryAccessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

async function parseError(resp: Response): Promise<ApiError> {
  let detail = `Request failed (${resp.status})`;
  try {
    const body = await resp.json();
    if (typeof body?.detail === 'string') {
      detail = body.detail;
    } else if (Array.isArray(body?.detail)) {
      detail = body.detail.map((d: any) => d?.msg || JSON.stringify(d)).join('; ');
    } else if (typeof body?.message === 'string') {
      detail = body.message;
    } else if (typeof body?.error === 'string') {
      if (
        resp.status === 401 &&
        body.error.includes('Missing Authorization header')
      ) {
        detail =
          'Backend API is not connected in this preview environment (port 8000 hit the preview host runtime instead of FastAPI). Run "docker compose up --build" or set BACKEND_URL / VITE_API_BASE_URL to your live FastAPI server.';
      } else {
        detail = body.error;
      }
    }
  } catch {
    const txt = await resp.text().catch(() => '');
    if (txt) detail = txt.slice(0, 250);
  }
  const err = new Error(detail) as ApiError;
  err.status = resp.status;
  err.detail = detail;
  return err;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (inMemoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  const resp = await fetch(resolveApiUrl(path), {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!resp.ok) {
    throw await parseError(resp);
  }

  if (resp.status === 204) {
    return undefined as T;
  }
  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const err = new Error(
      'API server returned an unexpected non-JSON response. Please refresh or check that the app server is running.'
    ) as ApiError;
    err.status = resp.status;
    err.detail = err.message;
    throw err;
  }
  return (await resp.json()) as T;
}

export function streamSseEvents(
  path: string,
  onEvent: (payload: any) => void,
  onError?: (err: Error) => void
): () => void {
  const controller = new AbortController();

  (async () => {
    try {
      const headers = new Headers();
      headers.set('Accept', 'text/event-stream');
      if (inMemoryAccessToken) {
        headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
      }
      const resp = await fetch(resolveApiUrl(path), {
        method: 'GET',
        headers,
        credentials: 'include',
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) {
        throw await parseError(resp);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';
        for (const chunk of chunks) {
          const dataLine = chunk
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('');
          if (dataLine) {
            try {
              onEvent(JSON.parse(dataLine));
            } catch {
              // ignore keepalive or malformed frame
            }
          }
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError' && onError) {
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  })();

  return () => controller.abort();
}


export async function apiDownload(path: string, fallbackFilename: string): Promise<void> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }
  const resp = await fetch(resolveApiUrl(path), {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!resp.ok) {
    throw await parseError(resp);
  }
  const blob = await resp.blob();
  const disp = resp.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || fallbackFilename || 'artifact.bin';
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    URL.revokeObjectURL(url);
  }
}
