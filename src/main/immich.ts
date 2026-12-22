// Minimal Immich REST client (v2.x API) used by the app.
export interface ImmichUser {
  id: string; name: string; email: string; isAdmin: boolean;
  profileImagePath: string; avatarColor?: string; deletedAt?: string | null;
  shouldChangePassword?: boolean;
}

export class ImmichApi {
  constructor(public baseUrl: string, private token?: string) {}

  withToken(token: string) { return new ImmichApi(this.baseUrl, token); }

  async req<T = any>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    let payload: any = undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(this.baseUrl + '/api' + path, { method, headers, body: payload });
    if (!r.ok) {
      let msg = r.statusText;
      try { const j: any = await r.json(); msg = j.message || msg; } catch { /* ignore */ }
      throw Object.assign(new Error(`Immich ${method} ${path}: ${r.status} ${msg}`), { status: r.status });
    }
    if (raw) return r as any;
    const text = await r.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  ping = async () => { try { return (await this.req('GET', '/server/ping')).res === 'pong'; } catch { return false; } };
  version = () => this.req<{ major: number; minor: number; patch: number }>('GET', '/server/version');
  serverConfig = () => this.req<{ isInitialized: boolean }>('GET', '/server/config');

  login = (email: string, password: string) =>
    this.req<{ accessToken: string; userId: string; isAdmin: boolean; shouldChangePassword: boolean }>('POST', '/auth/login', { email, password });
  logout = () => this.req('POST', '/auth/logout').catch(() => undefined);
  adminSignUp = (name: string, email: string, password: string) =>
    this.req<ImmichUser>('POST', '/auth/admin-sign-up', { name, email, password });

  listUsers = () => this.req<ImmichUser[]>('GET', '/admin/users?withDeleted=false');
  updateUser = (id: string, patch: Partial<{ name: string; password: string; shouldChangePassword: boolean; email: string }>) =>
    this.req<ImmichUser>('PUT', `/admin/users/${id}`, patch);
  createUser = (name: string, email: string, password: string) =>
    this.req<ImmichUser>('POST', '/admin/users', { name, email, password, shouldChangePassword: false });

  async profileImage(userId: string): Promise<{ mime: string; data: Buffer } | null> {
    try {
      const r: Response = await this.req('GET', `/users/${userId}/profile-image`, undefined, true);
      return { mime: r.headers.get('content-type') || 'image/jpeg', data: Buffer.from(await r.arrayBuffer()) };
    } catch { return null; }
  }

  /** A small picture of a photo or video, or null while Immich has not made it yet. */
  async thumbnail(assetId: string): Promise<{ mime: string; data: Buffer } | null> {
    try {
      const r: Response = await this.req('GET', `/assets/${assetId}/thumbnail?size=thumbnail`, undefined, true);
      return { mime: r.headers.get('content-type') || 'image/webp', data: Buffer.from(await r.arrayBuffer()) };
    } catch { return null; }
  }

  /** must be called with that user's own token */
  async setOwnProfileImage(file: Buffer, filename: string, mime: string) {
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(file)], { type: mime }), filename);
    return this.req('POST', '/users/profile-image', fd);
  }
  deleteOwnProfileImage = () => this.req('DELETE', '/users/profile-image');

  getSystemConfig = () => this.req<Record<string, any>>('GET', '/system-config');
  setSystemConfig = (cfg: Record<string, any>) => this.req('PUT', '/system-config', cfg);
  statistics = () => this.req<{ photos: number; videos: number; usage: number; usageByUser: any[] }>('GET', '/server/statistics');
}
