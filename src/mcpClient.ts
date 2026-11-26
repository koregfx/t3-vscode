import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import {
  extractErrorText,
  extractToolOutput,
  isSessionError,
  parseMcpHttpBody,
  parseWwwAuthenticateResourceMetadata,
} from './mcpProtocol';
import type { ConnectionStatus } from './types';

const PROTOCOL_VERSION = '2025-03-26';
const CLIENT_INFO = { name: 't3-vscode-quick', version: '0.1.0' };
const USER_AGENT = 't3-vscode-quick/0.1.0';

export const SECRET_AUTH_RECORD = 't3Code.authRecord';
export const SECRET_STATIC_TOKEN = 't3Code.staticToken';

export interface OAuthRecord {
  url: string;
  access_token: string;
  refresh_token?: string | null;
  client_id: string;
  client_secret?: string | null;
  token_endpoint: string;
  expires_at?: number | null;
}

export interface CredentialStore {
  getSecret(key: string): Promise<string | undefined>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  getMcpUrlSetting(): string;
  setMcpUrlSetting(url: string): Promise<void>;
  shouldImportNeovimAuth(): boolean;
  getDisconnectedOverride(): boolean;
  setDisconnectedOverride(val: boolean): Promise<void>;
  openExternalUrl(url: string): Promise<boolean>;
  copyToClipboard(text: string): Promise<void>;
}

interface EffectiveCredentials {
  url: string | null;
  token: string | null;
  authMode: 'oauth' | 'token' | 'env' | 'none';
  source: 'vscode' | 'nvim' | 'env' | 'none';
  oauthRecord: OAuthRecord | null;
}

interface OAuthMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes: string[];
  grant_types_supported: string[];
}

export class McpAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpAuthError';
  }
}

async function readJsonFile(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function getNeovimConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg || path.join(os.homedir(), '.config');
  return path.join(base, 't3-nvim');
}

function parseOAuthRecord(raw: string | Record<string, unknown> | null | undefined): OAuthRecord | null {
  if (!raw) {
    return null;
  }
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else {
    obj = raw;
  }
  if (!obj || typeof obj.access_token !== 'string' || !obj.access_token) {
    return null;
  }
  return {
    url: typeof obj.url === 'string' ? obj.url.trim() : '',
    access_token: obj.access_token,
    refresh_token: typeof obj.refresh_token === 'string' ? obj.refresh_token : null,
    client_id: typeof obj.client_id === 'string' ? obj.client_id : '',
    client_secret: typeof obj.client_secret === 'string' ? obj.client_secret : null,
    token_endpoint: typeof obj.token_endpoint === 'string' ? obj.token_endpoint : '',
    expires_at: typeof obj.expires_at === 'number' ? obj.expires_at : null,
  };
}

async function httpRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number
): Promise<{ status: number; headers: Headers; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method,
      headers: {
        'User-Agent': USER_AGENT,
        ...headers,
      },
      body,
      signal: controller.signal,
    });
    const text = await resp.text();
    return { status: resp.status, headers: resp.headers, text };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFirstJson(
  candidates: string[],
  timeoutMs = 15000
): Promise<{ url: string; data: Record<string, unknown> } | null> {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    try {
      const res = await httpRequest(
        'GET',
        candidate,
        { Accept: 'application/json' },
        undefined,
        timeoutMs
      );
      if (res.status === 200 && res.text) {
        const parsed = JSON.parse(res.text) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { url: candidate, data: parsed as Record<string, unknown> };
        }
      }
    } catch {
      // Try next metadata candidate
    }
  }
  return null;
}

export class McpClient {
  private readonly store: CredentialStore;
  private readonly sessionByUrl = new Map<string, string>();
  private readonly initInFlight = new Map<string, Promise<string | null>>();
  private rpcId = 1;
  private lastAuthError: string | null = null;

  constructor(store: CredentialStore) {
    this.store = store;
  }

  private nextRpcId(): number {
    this.rpcId += 1;
    return this.rpcId;
  }

  private async resolveEffective(): Promise<EffectiveCredentials> {
    const envUrl = process.env.T3_MCP_URL?.trim() || null;
    const envToken = process.env.T3_MCP_TOKEN?.trim() || null;
    const vsUrl = this.store.getMcpUrlSetting().trim() || null;
    const disconnected = this.store.getDisconnectedOverride();

    const vsToken = disconnected
      ? null
      : (await this.store.getSecret(SECRET_STATIC_TOKEN))?.trim() || null;
    const vsOauth = disconnected
      ? null
      : parseOAuthRecord(await this.store.getSecret(SECRET_AUTH_RECORD));

    let nvimUrl: string | null = null;
    let nvimToken: string | null = null;
    let nvimOauth: OAuthRecord | null = null;

    if (!disconnected && this.store.shouldImportNeovimAuth()) {
      const dir = getNeovimConfigDir();
      const [cfg, auth] = await Promise.all([
        readJsonFile(path.join(dir, 'config.json')),
        readJsonFile(path.join(dir, 'auth.json')),
      ]);
      const cfgUrl = typeof cfg?.url === 'string' ? cfg.url.trim() || null : null;
      const authUrl = typeof auth?.url === 'string' ? auth.url.trim() || null : null;
      nvimUrl = cfgUrl || authUrl;
      nvimToken = typeof cfg?.token === 'string' ? cfg.token.trim() || null : null;
      nvimOauth = parseOAuthRecord(auth);
    }

    const url = envUrl || vsUrl || nvimUrl || null;

    if (envToken) {
      return {
        url,
        token: envToken,
        authMode: 'env',
        source: 'env',
        oauthRecord: null,
      };
    }

    if (vsToken) {
      return {
        url,
        token: vsToken,
        authMode: 'token',
        source: 'vscode',
        oauthRecord: null,
      };
    }

    if (vsOauth && (!vsOauth.url || !url || vsOauth.url === url)) {
      return {
        url,
        token: vsOauth.access_token,
        authMode: 'oauth',
        source: 'vscode',
        oauthRecord: vsOauth,
      };
    }

    if (nvimToken) {
      return {
        url,
        token: nvimToken,
        authMode: 'token',
        source: 'nvim',
        oauthRecord: null,
      };
    }

    if (nvimOauth && (!nvimOauth.url || !url || nvimOauth.url === url)) {
      return {
        url,
        token: nvimOauth.access_token,
        authMode: 'oauth',
        source: 'nvim',
        oauthRecord: nvimOauth,
      };
    }

    return {
      url,
      token: null,
      authMode: 'none',
      source: 'none',
      oauthRecord: null,
    };
  }

  async getStatus(): Promise<ConnectionStatus> {
    const eff = await this.resolveEffective();
    const expiresAt = eff.oauthRecord?.expires_at ?? null;
    const expired = Boolean(expiresAt !== null && Date.now() / 1000 >= expiresAt);
    return {
      configured: Boolean(eff.url),
      authenticated: Boolean(eff.token),
      authMode: eff.authMode,
      source: eff.source,
      url: eff.url,
      expired,
      hasRefreshToken: Boolean(eff.oauthRecord?.refresh_token),
      authError: this.lastAuthError,
    };
  }

  async setUrl(rawUrl: string): Promise<void> {
    const clean = rawUrl.trim();
    this.sessionByUrl.clear();
    await this.store.setMcpUrlSetting(clean);
  }

  async setStaticToken(rawToken: string): Promise<void> {
    const clean = rawToken.trim();
    await this.store.setDisconnectedOverride(false);
    await this.store.deleteSecret(SECRET_AUTH_RECORD);
    await this.store.setSecret(SECRET_STATIC_TOKEN, clean);
    this.sessionByUrl.clear();
    this.lastAuthError = null;
  }

  async logout(): Promise<void> {
    this.sessionByUrl.clear();
    this.lastAuthError = null;
    await this.store.deleteSecret(SECRET_AUTH_RECORD);
    await this.store.deleteSecret(SECRET_STATIC_TOKEN);
    await this.store.setDisconnectedOverride(true);
  }

  private async refreshOAuthToken(
    record: OAuthRecord
  ): Promise<OAuthRecord | null> {
    if (!record.refresh_token || !record.token_endpoint || !record.client_id) {
      return null;
    }

    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: record.refresh_token,
      client_id: record.client_id,
    });
    if (record.url) {
      form.set('resource', record.url);
    }
    if (record.client_secret) {
      form.set('client_secret', record.client_secret);
    }

    try {
      const res = await httpRequest(
        'POST',
        record.token_endpoint,
        {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        form.toString(),
        20000
      );
      if (res.status !== 200) {
        return null;
      }
      const tok = JSON.parse(res.text) as Record<string, unknown>;
      if (!tok || typeof tok.access_token !== 'string' || !tok.access_token) {
        return null;
      }
      const updated: OAuthRecord = {
        ...record,
        access_token: tok.access_token,
        refresh_token:
          typeof tok.refresh_token === 'string'
            ? tok.refresh_token
            : record.refresh_token,
        expires_at:
          typeof tok.expires_in === 'number'
            ? Date.now() / 1000 + tok.expires_in
            : record.expires_at,
      };
      await this.store.setSecret(SECRET_AUTH_RECORD, JSON.stringify(updated));
      await this.store.setDisconnectedOverride(false);
      return updated;
    } catch {
      return null;
    }
  }

  private async mcpRequest(
    url: string,
    token: string | null,
    sessionId: string | null,
    payload: Record<string, unknown>,
    timeoutMs: number
  ): Promise<{
    status: number;
    sessionId: string | null;
    parsed: Record<string, unknown> | null;
    rawText: string;
  }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (sessionId) {
      headers['Mcp-Session-Id'] = sessionId;
    }

    const res = await httpRequest(
      'POST',
      url,
      headers,
      JSON.stringify(payload),
      timeoutMs
    );
    const respSid = res.headers.get('mcp-session-id');
    const ct = res.headers.get('content-type') ?? '';
    const rpcId =
      typeof payload.id === 'number' || typeof payload.id === 'string'
        ? payload.id
        : undefined;
    const parsed = parseMcpHttpBody(res.text, ct, rpcId);
    return { status: res.status, sessionId: respSid, parsed, rawText: res.text };
  }

  private async doInitialize(
    url: string,
    token: string | null
  ): Promise<{
    status: number;
    sessionId: string | null;
    parsed: Record<string, unknown> | null;
    rawText: string;
  }> {
    const initPayload = {
      jsonrpc: '2.0',
      id: this.nextRpcId(),
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      },
    };
    const res = await this.mcpRequest(url, token, null, initPayload, 30000);
    if (res.status >= 200 && res.status < 300) {
      if (res.sessionId) {
        this.sessionByUrl.set(url, res.sessionId);
        try {
          await this.mcpRequest(
            url,
            token,
            res.sessionId,
            { jsonrpc: '2.0', method: 'notifications/initialized' },
            10000
          );
        } catch {
          // Best-effort initialized notification
        }
      } else {
        this.sessionByUrl.delete(url);
      }
    }
    return res;
  }

  private async ensureSession(
    url: string,
    token: string | null,
    oauthRecord: OAuthRecord | null
  ): Promise<{ sessionId: string | null; token: string | null }> {
    const cached = this.sessionByUrl.get(url);
    if (cached) {
      return { sessionId: cached, token };
    }

    const inflight = this.initInFlight.get(url);
    if (inflight) {
      const sid = await inflight;
      return { sessionId: sid, token };
    }

    let currentToken = token;
    const run = (async () => {
      let initRes = await this.doInitialize(url, currentToken);
      if (initRes.status === 401 && oauthRecord?.refresh_token) {
        const refreshed = await this.refreshOAuthToken(oauthRecord);
        if (refreshed) {
          currentToken = refreshed.access_token;
          initRes = await this.doInitialize(url, currentToken);
        }
      }
      if (initRes.status === 401) {
        this.lastAuthError = 'No autorizado (HTTP 401). Inicia sesión en T3 Code.';
        throw new McpAuthError(this.lastAuthError);
      }
      if (initRes.status < 200 || initRes.status >= 300) {
        throw new Error(
          `Error inicializando sesión MCP (HTTP ${initRes.status}): ${initRes.rawText}`
        );
      }
      if (initRes.parsed && typeof initRes.parsed.error === 'object' && initRes.parsed.error) {
        const errObj = initRes.parsed.error as Record<string, unknown>;
        throw new Error(String(errObj.message ?? JSON.stringify(errObj)));
      }
      return initRes.sessionId;
    })();

    this.initInFlight.set(url, run);
    try {
      const sid = await run;
      return { sessionId: sid, token: currentToken };
    } finally {
      this.initInFlight.delete(url);
    }
  }

  async callTool<T = unknown>(
    toolName: string,
    args: Record<string, unknown> = {},
    timeoutMs = 30000
  ): Promise<T> {
    const eff = await this.resolveEffective();
    if (!eff.url) {
      throw new Error('T3 MCP URL no configurada. Ejecuta "T3 Code: Configurar conexión MCP".');
    }

    const url = eff.url;
    let token = eff.token;
    let oauthRecord = eff.oauthRecord;

    if (
      eff.authMode === 'oauth' &&
      oauthRecord?.expires_at &&
      Date.now() / 1000 >= oauthRecord.expires_at - 60
    ) {
      const refreshed = await this.refreshOAuthToken(oauthRecord);
      if (refreshed) {
        oauthRecord = refreshed;
        token = refreshed.access_token;
      }
    }

    const hadCachedSession = this.sessionByUrl.has(url);
    const ensured = await this.ensureSession(url, token, oauthRecord);
    let sessionId = ensured.sessionId;
    token = ensured.token;

    const callPayload = {
      jsonrpc: '2.0',
      id: this.nextRpcId(),
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    };

    let res = await this.mcpRequest(url, token, sessionId, callPayload, timeoutMs);
    if (res.sessionId && res.sessionId !== sessionId) {
      sessionId = res.sessionId;
      this.sessionByUrl.set(url, res.sessionId);
    }

    if (res.status === 401 && eff.authMode === 'oauth' && oauthRecord?.refresh_token) {
      const refreshed = await this.refreshOAuthToken(oauthRecord);
      if (refreshed) {
        oauthRecord = refreshed;
        token = refreshed.access_token;
        res = await this.mcpRequest(url, token, sessionId, callPayload, timeoutMs);
      }
    }

    if (hadCachedSession && isSessionError(res.status, res.parsed)) {
      this.sessionByUrl.delete(url);
      const reEnsured = await this.ensureSession(url, token, oauthRecord);
      sessionId = reEnsured.sessionId;
      token = reEnsured.token;
      res = await this.mcpRequest(url, token, sessionId, callPayload, timeoutMs);
    }

    if (res.status === 401) {
      this.lastAuthError = 'No autorizado (HTTP 401). Inicia sesión nuevamente en T3 Code.';
      throw new McpAuthError(this.lastAuthError);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Error HTTP ${res.status} llamando a ${toolName}: ${res.rawText}`
      );
    }
    if (!res.parsed) {
      throw new Error(`Respuesta vacía o inválida de ${toolName}: ${res.rawText}`);
    }
    if (res.parsed.error && typeof res.parsed.error === 'object') {
      const errObj = res.parsed.error as Record<string, unknown>;
      throw new Error(String(errObj.message ?? JSON.stringify(errObj)));
    }

    this.lastAuthError = null;
    const result = res.parsed.result;
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      return result as T;
    }
    const resultObj = result as Record<string, unknown>;
    if (resultObj.isError) {
      throw new Error(extractErrorText(resultObj));
    }
    return extractToolOutput(resultObj) as T;
  }

  private async discoverOAuth(mcpUrl: string): Promise<OAuthMetadata> {
    const parsed = new URL(mcpUrl);
    const origin = parsed.origin;
    const urlPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';

    let fromHeader: string | null = null;
    try {
      const probe = await httpRequest(
        'POST',
        mcpUrl,
        {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: CLIENT_INFO,
          },
        }),
        15000
      );
      if (probe.status === 401) {
        fromHeader = parseWwwAuthenticateResourceMetadata(
          probe.headers.get('www-authenticate')
        );
      }
    } catch {
      // Fall back to well-known paths
    }

    const prRes = await fetchFirstJson([
      fromHeader ?? '',
      urlPath ? `${origin}/.well-known/oauth-protected-resource${urlPath}` : '',
      `${origin}/.well-known/oauth-protected-resource`,
    ]);
    const prMeta = prRes?.data ?? {};

    const authServers = prMeta.authorization_servers;
    const asUrl =
      Array.isArray(authServers) && authServers.length > 0
        ? String(authServers[0])
        : origin;

    let scopes = Array.isArray(prMeta.scopes_supported)
      ? prMeta.scopes_supported
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];

    const asParsed = new URL(asUrl);
    const asOrigin = asParsed.origin;
    const asPath = asParsed.pathname.replace(/\/+$/, '');
    const asBase = asUrl.replace(/\/+$/, '');

    const asRes = await fetchFirstJson([
      asPath ? `${asOrigin}/.well-known/oauth-authorization-server${asPath}` : '',
      `${asBase}/.well-known/oauth-authorization-server`,
      `${asOrigin}/.well-known/oauth-authorization-server`,
      `${asBase}/.well-known/openid-configuration`,
      `${asOrigin}/.well-known/openid-configuration`,
    ]);

    if (!asRes) {
      throw new Error(`No se pudo descubrir la metadata OAuth para ${mcpUrl}`);
    }

    const asMeta = asRes.data;
    if (
      typeof asMeta.authorization_endpoint !== 'string' ||
      typeof asMeta.token_endpoint !== 'string'
    ) {
      throw new Error(
        'La metadata OAuth no incluye authorization_endpoint/token_endpoint'
      );
    }

    if (scopes.length === 0 && Array.isArray(asMeta.scopes_supported)) {
      scopes = asMeta.scopes_supported.filter(
        (s): s is string => typeof s === 'string' && s.trim().length > 0
      );
    }

    const grantTypesSupported =
      Array.isArray(asMeta.grant_types_supported) &&
      asMeta.grant_types_supported.length > 0
        ? asMeta.grant_types_supported.filter(
            (g): g is string => typeof g === 'string' && g.trim().length > 0
          )
        : ['authorization_code'];

    return {
      authorization_endpoint: asMeta.authorization_endpoint,
      token_endpoint: asMeta.token_endpoint,
      registration_endpoint:
        typeof asMeta.registration_endpoint === 'string'
          ? asMeta.registration_endpoint
          : undefined,
      scopes,
      grant_types_supported: grantTypesSupported,
    };
  }

  async loginWithOAuth(
    inputUrl?: string,
    opts?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      onAuthUrl?: (authUrl: string) => void;
    }
  ): Promise<string> {
    const eff = await this.resolveEffective();
    const mcpUrl = (inputUrl ?? eff.url ?? '').trim();
    if (!mcpUrl) {
      throw new Error('Falta la URL del endpoint MCP de T3 Code.');
    }

    await this.setUrl(mcpUrl);
    await this.store.setDisconnectedOverride(false);

    const meta = await this.discoverOAuth(mcpUrl);
    if (!meta.registration_endpoint) {
      throw new Error(
        'El servidor OAuth no expone registration_endpoint (DCR).'
      );
    }

    let resolveCallback!: (params: URLSearchParams) => void;
    let rejectCallback!: (err: Error) => void;
    const callbackPromise = new Promise<URLSearchParams>((resolve, reject) => {
      resolveCallback = resolve;
      rejectCallback = reject;
    });

    const server = http.createServer((req, res) => {
      try {
        const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (parsed.pathname !== '/callback') {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const html =
          '<!doctype html><html lang="es"><head><meta charset="utf-8">' +
          '<title>T3 Code + VS Code</title>' +
          '<style>body{font-family:system-ui,sans-serif;background:#1e1e2e;color:#cdd6f4;' +
          'display:flex;align-items:center;justify-content:center;height:100vh;margin:0}' +
          '.card{background:#181825;border:1px solid #313244;border-radius:12px;padding:28px 32px;' +
          'max-width:440px;text-align:center}h2{color:#cba6f7;margin-top:0}</style></head>' +
          '<body><div class="card"><h2>VS Code conectado con T3 Code</h2>' +
          '<p>Autorización recibida. Ya puedes cerrar esta pestaña y volver a VS Code.</p>' +
          '</div></body></html>';
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
        });
        res.end(html);
        resolveCallback(parsed.searchParams);
      } catch (err) {
        rejectCallback(err instanceof Error ? err : new Error(String(err)));
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      throw new Error('No se pudo abrir puerto local para callback OAuth.');
    }
    const redirectUri = `http://127.0.0.1:${addr.port}/callback`;

    const timeoutMs = opts?.timeoutMs ?? 180000;
    let timeoutHandle: NodeJS.Timeout | undefined;
    const abortHandler = () =>
      rejectCallback(new Error('Autenticación OAuth cancelada por el usuario.'));
    opts?.signal?.addEventListener('abort', abortHandler, { once: true });

    try {
      const supported = new Set(meta.grant_types_supported);
      const grantTypes = ['authorization_code', 'refresh_token'].filter((g) =>
        supported.has(g)
      );
      if (grantTypes.length === 0) {
        grantTypes.push('authorization_code');
      }

      const regRes = await httpRequest(
        'POST',
        meta.registration_endpoint,
        {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        JSON.stringify({
          client_name: 'VS Code (T3 Code)',
          redirect_uris: [redirectUri],
          grant_types: grantTypes,
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
        20000
      );

      if (regRes.status !== 200 && regRes.status !== 201) {
        throw new Error(
          `Fallo en registro DCR (${regRes.status}): ${regRes.text}`
        );
      }

      const regData = JSON.parse(regRes.text) as Record<string, unknown>;
      const clientId = String(regData.client_id ?? '');
      const clientSecret =
        typeof regData.client_secret === 'string' ? regData.client_secret : null;
      if (!clientId) {
        throw new Error('El registro DCR no devolvió client_id.');
      }

      const codeVerifier = crypto.randomBytes(36).toString('base64url');
      const codeChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');
      const oauthState = crypto.randomBytes(24).toString('base64url');

      const authUrlObj = new URL(meta.authorization_endpoint);
      authUrlObj.searchParams.set('response_type', 'code');
      authUrlObj.searchParams.set('client_id', clientId);
      authUrlObj.searchParams.set('redirect_uri', redirectUri);
      authUrlObj.searchParams.set('code_challenge', codeChallenge);
      authUrlObj.searchParams.set('code_challenge_method', 'S256');
      authUrlObj.searchParams.set('state', oauthState);
      authUrlObj.searchParams.set('resource', mcpUrl);
      if (meta.scopes.length > 0) {
        authUrlObj.searchParams.set('scope', meta.scopes.join(' '));
      }

      const authorizationUrl = authUrlObj.toString();
      await this.store.copyToClipboard(authorizationUrl);
      opts?.onAuthUrl?.(authorizationUrl);
      await this.store.openExternalUrl(authorizationUrl);

      timeoutHandle = setTimeout(() => {
        rejectCallback(
          new Error('Tiempo de espera agotado esperando la autorización OAuth.')
        );
      }, timeoutMs);

      const params = await callbackPromise;
      const errParam = params.get('error');
      if (errParam) {
        throw new Error(
          `Autorización denegada: ${params.get('error_description') ?? errParam}`
        );
      }
      if (params.get('state') !== oauthState) {
        throw new Error('El parámetro state de OAuth no coincide.');
      }
      const code = params.get('code');
      if (!code) {
        throw new Error('El callback OAuth no devolvió código de autorización.');
      }

      const tokForm = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: codeVerifier,
        resource: mcpUrl,
      });
      if (clientSecret) {
        tokForm.set('client_secret', clientSecret);
      }

      const tokRes = await httpRequest(
        'POST',
        meta.token_endpoint,
        {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        tokForm.toString(),
        20000
      );
      if (tokRes.status !== 200) {
        throw new Error(
          `Error intercambiando el token OAuth (${tokRes.status}): ${tokRes.text}`
        );
      }

      const tokData = JSON.parse(tokRes.text) as Record<string, unknown>;
      if (typeof tokData.access_token !== 'string' || !tokData.access_token) {
        throw new Error('La respuesta OAuth no contiene access_token.');
      }

      const record: OAuthRecord = {
        url: mcpUrl,
        access_token: tokData.access_token,
        refresh_token:
          typeof tokData.refresh_token === 'string' ? tokData.refresh_token : null,
        client_id: clientId,
        client_secret: clientSecret,
        token_endpoint: meta.token_endpoint,
        expires_at:
          typeof tokData.expires_in === 'number'
            ? Date.now() / 1000 + tokData.expires_in
            : null,
      };

      await this.store.setSecret(SECRET_AUTH_RECORD, JSON.stringify(record));
      await this.store.deleteSecret(SECRET_STATIC_TOKEN);
      this.sessionByUrl.clear();
      this.lastAuthError = null;
      return mcpUrl;
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      opts?.signal?.removeEventListener('abort', abortHandler);
      server.close();
    }
  }
}

export function createReadOnlyNodeStore(): CredentialStore {
  return {
    async getSecret() {
      return undefined;
    },
    async setSecret() {},
    async deleteSecret() {},
    getMcpUrlSetting() {
      return '';
    },
    async setMcpUrlSetting() {},
    shouldImportNeovimAuth() {
      return true;
    },
    getDisconnectedOverride() {
      return false;
    },
    async setDisconnectedOverride() {},
    async openExternalUrl() {
      return false;
    },
    async copyToClipboard() {},
  };
}
