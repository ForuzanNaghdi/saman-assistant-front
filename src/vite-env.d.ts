/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  /** Same-origin prefix the container edge strips before proxying (default `/api`). */
  readonly VITE_API_PREFIX?: string;
  readonly VITE_PROXY_TARGET?: string;
  readonly VITE_IDENTITY_HEADER?: string;
  /** Keycloak base URL, for example https://dev-sts.si24.ir */
  readonly VITE_KEYCLOAK_URL?: string;
  /** Keycloak realm, for example `saman-ca` */
  readonly VITE_KEYCLOAK_REALM?: string;
  /**
   * Public SPA client id, for example `innovation-ca-web-client` (not
   * `innovation-ca-client`, which does not exist in realm `saman-ca`). Empty
   * disables login on the login screen (a notice replaces the button; there is
   * no guest path). This is a public client: no client secret belongs here.
   */
  readonly VITE_KEYCLOAK_CLIENT?: string;
  /** Same-origin collector route, for example `/observability/logs`. */
  readonly VITE_LOG_ENDPOINT?: string;
  readonly VITE_LOG_LEVEL?: 'debug' | 'info' | 'warn' | 'error';
  readonly VITE_ENVIRONMENT?: string;
  readonly VITE_RELEASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Injected by vite.config.ts; identifies the build in every log record. */
declare const __APP_RELEASE__: string;
