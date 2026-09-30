export class EvalApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

export class AuthenticatedEvalApiClient {
  private cookie = '';

  constructor(private readonly baseUrl: string) {}

  async login(email: string, password: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    await this.expectOk(response);
    const setCookie = response.headers.get('set-cookie');
    if (!setCookie) throw new Error('Login succeeded without a session cookie');
    this.cookie = setCookie.split(';', 1)[0] ?? '';
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(this.url(path), {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        Cookie: this.cookie,
        ...init.headers,
      },
    });
    await this.expectOk(response);
    return response.json() as Promise<T>;
  }

  private url(path: string): string {
    return `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  }

  private async expectOk(response: Response): Promise<void> {
    if (response.ok) return;
    const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
    throw new EvalApiError(response.status, body.code, body.error ?? `HTTP ${response.status}`);
  }
}
