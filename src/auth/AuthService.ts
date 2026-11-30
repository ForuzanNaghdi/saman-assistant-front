import Keycloak from 'keycloak-js';
import type { KeycloakInitOptions, KeycloakTokenParsed } from 'keycloak-js';
import { logger } from '../lib/logger';

/**
 * Stable account data read from the verified access token.
 *
 * `subject` is the token's `sub` claim: the only identifier that stays the same
 * across logins. It is deliberately not `sid`, which names a single session and
 * changes on every sign-in.
 */
export interface AccountInfo {
  subject: string;
  username: string;
  name: string;
  email?: string;
  roles: string[];
}

export type AuthStatus = 'authenticated' | 'anonymous' | 'unconfigured' | 'error';

export interface AuthInitResult {
  status: AuthStatus;
  /** Persian, user-facing message when the status is `error`. */
  message?: string;
}

interface KeycloakSettings {
  url: string;
  realm: string;
  clientId: string;
}

const SSO_UNAVAILABLE =
  'ورود سازمانی در دسترس نیست. لطفاً دوباره تلاش کنید.';

/** Remaining validity, in seconds, under which the access token is refreshed. */
export const TOKEN_MIN_VALIDITY_SECONDS = 30;

/**
 * Upper bound for the boot-time session probe. Discovery or the silent-check
 * iframe can hang on a blocked network or a third-party-cookie prompt; without
 * a deadline the loading screen would never end. After this the app shows the
 * login screen instead, and a click retries with a fresh client.
 */
const INIT_TIMEOUT_MS = 6000;

const INIT_TIMEOUT_CODE = 'KEYCLOAK_INIT_TIMEOUT';

let settings: KeycloakSettings | null | undefined;
let client: Keycloak | null = null;
let initialised = false;
let initPromise: Promise<AuthInitResult> | null = null;
let expiredNotified = false;
let refreshInFlight: Promise<string | null> | null = null;
const expiryListeners = new Set<() => void>();

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Config is read once: Vite inlines these values at build time. */
function readSettings(): KeycloakSettings | null {
  const url = asString(import.meta.env.VITE_KEYCLOAK_URL).replace(/\/+$/, '');
  const realm = asString(import.meta.env.VITE_KEYCLOAK_REALM);
  const clientId = asString(import.meta.env.VITE_KEYCLOAK_CLIENT);
  return url && realm && clientId ? { url, realm, clientId } : null;
}

/**
 * Where Keycloak sends the browser after login and after logout. It follows the
 * app's base URL so a deployment under a sub-path still returns to the app.
 */
function appRedirectUri(): string {
  try {
    const url = new URL(document.baseURI);
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return `${window.location.origin}/`;
  }
}

function readRoles(parsed: KeycloakTokenParsed): string[] {
  const roles = new Set<string>();

  const realm = parsed.realm_access as { roles?: unknown } | undefined;
  if (realm && Array.isArray(realm.roles)) {
    for (const role of realm.roles) {
      if (typeof role === 'string' && role) roles.add(role);
    }
  }

  const resources = parsed.resource_access as
    | Record<string, { roles?: unknown }>
    | undefined;
  if (resources && typeof resources === 'object') {
    for (const entry of Object.values(resources)) {
      if (!entry || !Array.isArray(entry.roles)) continue;
      for (const role of entry.roles) {
        if (typeof role === 'string' && role) roles.add(role);
      }
    }
  }

  return [...roles];
}

/** Marks the session dead, tells every listener once, and never throws. */
function expireSession(): void {
  const kc = client;
  if (kc?.authenticated) kc.clearToken();
  if (expiredNotified) return;
  expiredNotified = true;

  logger.warn('auth.session_expired', {
    message: 'نشست ورود منقضی شد و توکن معتبری باقی نماند.',
    errorKind: 'auth',
    errorCode: 'SESSION_EXPIRED',
    result: 'expired',
  });

  for (const listener of [...expiryListeners]) {
    try {
      listener();
    } catch {
      // A broken listener must not stop the others or break auth.
    }
  }
}

function getClient(): Keycloak | null {
  if (client) return client;
  if (settings === undefined) settings = readSettings();
  if (settings === null) return null;

  const kc = new Keycloak({
    url: settings.url,
    realm: settings.realm,
    clientId: settings.clientId,
  });

  // checkLoginIframe is off: a refresh is driven by updateToken() on each
  // protected call, which works even when the iframe's cookies are blocked.
  kc.onTokenExpired = () => {
    void ensureFreshToken();
  };
  kc.onAuthSuccess = () => {
    expiredNotified = false;
  };

  client = kc;
  return kc;
}

/**
 * True when URL, realm and client id are all present. An empty client id is the
 * expected state until the Keycloak team issues one; the SSO button then stays
 * an explanatory notice instead of starting a redirect that cannot succeed.
 */
export function isSsoConfigured(): boolean {
  return getClient() !== null;
}

/**
 * Boot-time session check. Uses check-sso: it never redirects, so a visitor
 * without a session lands on the login screen and no loop is possible.
 */
export function initAuth(): Promise<AuthInitResult> {
  if (!initPromise) {
    // This promise must never reject: the caller is the app's entry gate, and a
    // rejection there would leave the "checking session" screen up forever.
    initPromise = runInit().catch(() => ({
      status: 'error' as const,
      message: SSO_UNAVAILABLE,
    }));
  }
  return initPromise;
}

/**
 * True once keycloak-js can build an authorization URL. The library sets
 * `endpoints` during `init()` (before the silent-check iframe runs) as
 * **builder functions** — `authorize()`, `token()`, … — never as OIDC metadata
 * fields such as `authorizationEndpoint` (keycloak-js 26.2.5, lib/keycloak.js
 * `#setupEndpoints`). Checking the wrong shape made every failed probe discard
 * the client, so the login button could never recover. `endpoints` is public at
 * runtime but absent from the typings, hence the narrow cast.
 */
function hasAuthorizationEndpoint(kc: Keycloak | null): boolean {
  if (!kc) return false;
  const endpoints = (kc as unknown as { endpoints?: { authorize?: unknown } })
    .endpoints;
  return typeof endpoints?.authorize === 'function';
}

/** Rejects if `promise` does not settle within `ms`; never leaves a timer behind. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(INIT_TIMEOUT_CODE)), ms);
  });

  return Promise.race([promise, deadline]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function runInit(): Promise<AuthInitResult> {
  const options: KeycloakInitOptions = {
    onLoad: 'check-sso',
    flow: 'standard',
    pkceMethod: 'S256',
    checkLoginIframe: false,
    silentCheckSsoRedirectUri: new URL(
      'silent-check-sso.html',
      document.baseURI,
    ).toString(),
    silentCheckSsoFallback: true,
  };

  let kc: Keycloak | null = null;

  try {
    kc = getClient();
    if (!kc) return { status: 'unconfigured' };

    const authenticated = await withTimeout(kc.init(options), INIT_TIMEOUT_MS);
    initialised = true;
    expiredNotified = false;
    return { status: authenticated ? 'authenticated' : 'anonymous' };
  } catch (error) {
    // Do not log the error object: Keycloak errors can echo the callback URL.
    const timedOut = error instanceof Error && error.message === INIT_TIMEOUT_CODE;

    // Discovery may succeed while the silent-check iframe never answers — for
    // example when its redirect URI is not registered in the Keycloak client,
    // so Keycloak renders an error page instead of posting back. The realm
    // endpoints are known by then, which means the login button can still send
    // the browser to Keycloak, where the real configuration error is visible.
    const canLogin = hasAuthorizationEndpoint(kc);

    if (canLogin) {
      // Keep the instance: `login()` builds on the endpoints already loaded.
      initialised = true;
    } else {
      // Discard the half-initialised instance so a later click starts clean:
      // keycloak-js refuses a second init() on the same object.
      client = null;
      initialised = false;
      initPromise = null;
    }

    logger.warn('auth.init_failed', {
      message: 'بررسی نشست سازمانی در آغاز برنامه ناموفق بود.',
      errorKind: 'auth',
      errorCode: timedOut ? 'AUTH_INIT_TIMEOUT' : 'AUTH_INIT_FAILED',
      result: timedOut ? 'timeout' : 'failed',
    });

    // With a usable client the visitor is simply not signed in yet; the login
    // click path stays available instead of being replaced by a dead notice.
    return canLogin ? { status: 'anonymous' } : { status: 'error', message: SSO_UNAVAILABLE };
  }
}

/** Starts the top-level redirect to Keycloak. Only ever called from a click. */
export async function login(): Promise<void> {
  expiredNotified = false;

  // keycloak-js can only build the authorization URL after init() has set the
  // realm endpoints. If init timed out (unreachable server, blocked iframe),
  // fail fast so the UI can explain it instead of hanging on a spinner.
  if (!initialised) await initAuth();

  const kc = getClient();
  if (!kc) return;
  if (!initialised) throw new Error('Keycloak init did not complete');

  await kc.login({ redirectUri: appRedirectUri() });
}

/**
 * Ends the SSO session at Keycloak and returns to the app, where check-sso
 * finds no session and the login screen appears. Falls back to the logout URL
 * when the end-session request itself fails.
 */
export async function logout(): Promise<void> {
  expiredNotified = false;

  const kc = client;
  if (!kc) return;
  if (!kc.authenticated) {
    kc.clearToken();
    return;
  }

  try {
    await kc.logout({ redirectUri: appRedirectUri() });
  } catch {
    try {
      window.location.assign(kc.createLogoutUrl({ redirectUri: appRedirectUri() }));
    } catch {
      logger.warn('auth.logout_failed', {
        message: 'خروج کامل از سامانهٔ هویت ممکن نشد.',
        errorKind: 'auth',
        errorCode: 'AUTH_LOGOUT_FAILED',
        result: 'failed',
      });
    }
  }
}

/** Current access token, or null. Never persisted anywhere. */
export function getToken(): string | null {
  return client?.token ?? null;
}

export function isAuthenticated(): boolean {
  return Boolean(client?.authenticated && client.token);
}

/**
 * Returns a token with at least `minValidity` seconds left, refreshing it first
 * when needed. Concurrent callers share one refresh. A failed refresh expires
 * the session exactly once.
 */
export function ensureFreshToken(
  minValidity = TOKEN_MIN_VALIDITY_SECONDS,
): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  const pending = runRefresh(minValidity);
  refreshInFlight = pending;
  void pending.finally(() => {
    if (refreshInFlight === pending) refreshInFlight = null;
  });
  return pending;
}

async function runRefresh(minValidity: number): Promise<string | null> {
  const kc = client;
  if (!kc || !kc.authenticated) return null;

  try {
    await kc.updateToken(minValidity);
  } catch {
    expireSession();
    return null;
  }

  const token = kc.token;
  if (!token) {
    expireSession();
    return null;
  }
  return token;
}

/**
 * Called by the API layer on 401. Visitors without a session are unaffected:
 * only a real organizational session is expired.
 */
export function notifyUnauthorized(): void {
  if (!client?.authenticated) return;
  expireSession();
}

export type SessionExpiredListener = () => void;

export function onSessionExpired(listener: SessionExpiredListener): () => void {
  expiryListeners.add(listener);
  return () => {
    expiryListeners.delete(listener);
  };
}

/** Profile of the signed-in user, or null when there is no session. */
export function getUserInfo(): AccountInfo | null {
  const kc = client;
  if (!kc || !kc.authenticated) return null;

  const parsed = kc.tokenParsed;
  if (!parsed) return null;

  const subject = asString(parsed.sub);
  if (!subject) {
    logger.warn('auth.subject_missing', {
      message: 'توکن ورودی شناسهٔ پایدار کاربر (sub) نداشت.',
      errorKind: 'contract',
      errorCode: 'AUTH_SUBJECT_MISSING',
      result: 'failed',
    });
    return null;
  }

  const username = asString(parsed.preferred_username) || subject;
  const fullName =
    asString(parsed.name) ||
    [asString(parsed.given_name), asString(parsed.family_name)]
      .filter(Boolean)
      .join(' ');
  // Keycloak's default `email` mapper puts `email` in the ID token and in
  // userinfo, but not in the access token. Reading only the access token
  // (`tokenParsed`) silently drops it; read the ID token first and fall back.
  const idParsed = kc.idTokenParsed;
  const email = asString(idParsed?.email) || asString(parsed.email);

  return {
    subject,
    username,
    name: fullName || username,
    ...(email ? { email } : {}),
    roles: readRoles(parsed),
  };
}
