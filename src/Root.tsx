import { useCallback, useEffect, useState } from 'react';
import { App } from './App';
import {
  getUserInfo,
  initAuth,
  isSsoConfigured,
  login,
  logout,
  onSessionExpired,
  type AccountInfo,
} from './auth/AuthService';
import { LoginScreen } from './components/LoginScreen';
import { logger } from './lib/logger';
import { readStorage, removeStorage, writeStorage } from './lib/storage';

// Same keys and shape App uses (src/App.tsx:20-22).
const USER_KEY = 'saman.user';
const SESSION_KEY = 'saman.session';
const GUEST_KEY = 'saman.guest';
const IDENTITY_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;

type Phase = 'anonymous' | 'authenticated';

function validIdentity(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return IDENTITY_PATTERN.test(trimmed) ? trimmed : null;
}

function savedIdentity(): string | null {
  return validIdentity(readStorage(USER_KEY));
}

/**
 * A Keycloak identity replaces whatever is stored and drops the active
 * conversation, so the previous account's messages never reappear.
 */
function adoptOrgIdentity(subject: string): void {
  if (savedIdentity() === subject) return;
  writeStorage(USER_KEY, subject);
  removeStorage(GUEST_KEY);
  removeStorage(SESSION_KEY);
}

/** Logging out (or losing the session) leaves no identity behind. */
function clearStoredIdentity(): void {
  removeStorage(USER_KEY);
  removeStorage(SESSION_KEY);
  removeStorage(GUEST_KEY);
}

/**
 * Entry gate and auth state machine.
 *
 * - `anonymous`: the login screen, shown immediately on load. The silent
 *   `check-sso` probe runs in the background; if it finds a session the app
 *   upgrades to `authenticated`. No automatic redirect is performed, so no
 *   redirect loop exists.
 * - `authenticated`: an organizational session only — `account` is set and the
 *   browser token lives in memory. Organizational login is the single entry
 *   path; the former guest path was removed.
 */
export function Root() {
  // The login screen is the first thing the user sees: there is no blocking
  // "checking session" screen. The silent check-sso probe runs in the
  // background and upgrades straight to the app if a session exists.
  const [phase, setPhase] = useState<Phase>('anonymous');
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState(0);

  useEffect(() => {
    let active = true;

    void (async () => {
      // A visible record at both ends of the probe: without it a clean boot
      // writes no log at all, which looks like logging is broken.
      logger.debug('auth.probe_started', {
        message: 'بررسی نشست سازمانی در پس‌زمینه آغاز شد.',
        result: 'started',
      });

      let result: Awaited<ReturnType<typeof initAuth>>;
      try {
        result = await initAuth();
      } catch {
        // initAuth never rejects by contract; belt and braces.
        result = {
          status: 'error',
          message: 'ورود سازمانی در دسترس نیست. لطفاً دوباره تلاش کنید.',
        };
      }
      if (!active) return;

      logger.debug('auth.probe_finished', {
        message: 'بررسی نشست سازمانی پایان یافت.',
        result: result.status,
      });

      if (result.status === 'authenticated') {
        const info = getUserInfo();
        if (info) {
          adoptOrgIdentity(info.subject);
          setAccount(info);
          setPhase('authenticated');
          return;
        }
        setError('شناسهٔ کاربر از سامانهٔ هویت دریافت نشد. دوباره وارد شوید.');
        return;
      }

      // `anonymous`: stay on the login screen already on display.
      // `error`: the organizational path could not start. Show the reason; the
      // organizational action stays in place.
      // `unconfigured`: the build carries no Keycloak settings; the screen
      // explains that and offers no other entry path.
      if (result.status === 'error') setError(result.message ?? null);
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(
    () =>
      onSessionExpired(() => {
        clearStoredIdentity();
        setAccount(null);
        setError('نشست شما منقضی شده است. لطفاً دوباره وارد شوید.');
        setRunId((value) => value + 1);
        setPhase('anonymous');
        logger.info('auth.session_cleared', {
          message: 'داده‌های هویتی پس از انقضای نشست پاک شد.',
          result: 'expired',
        });
      }),
    [],
  );

  const startSso = useCallback(() => {
    setError(null);
    void login().catch(() => {
      // The click could not start the redirect. Keep the organizational action
      // in place and explain the failure below it.
      setError('ورود سازمانی انجام نشد. لطفاً دوباره تلاش کنید.');
    });
  }, []);

  const handleLogout = useCallback(() => {
    clearStoredIdentity();
    setAccount(null);
    setError(null);
    setRunId((value) => value + 1);
    setPhase('anonymous');

    // Redirects to Keycloak's end-session endpoint; the return trip runs
    // check-sso again and lands on the login screen.
    void logout();
  }, []);

  if (phase === 'anonymous') {
    return (
      <LoginScreen
        onSso={isSsoConfigured() ? startSso : undefined}
        error={error}
      />
    );
  }

  return <App key={runId} account={account} onLogout={handleLogout} />;
}
