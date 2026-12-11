let csrfToken = '';

export function setCsrfToken(token: string) {
  csrfToken = token || '';
}

export async function api<T = unknown>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  const method = (options.method || 'GET').toUpperCase();
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (!isFormData && !headers.has('Content-Type') && options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) {
    headers.set('X-CSRF-Token', csrfToken);
  }

  const resp = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin'
  });

  const text = await resp.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text || `HTTP ${resp.status}` };
  }

  if (!resp.ok) {
    const msg = (data as { error?: string })?.error || `请求失败 (${resp.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export async function uploadImage(file: File): Promise<{ url: string }> {
  const fd = new FormData();
  fd.append('file', file);
  return api<{ url: string }>('/admin/api/upload', {
    method: 'POST',
    body: fd
  });
}
