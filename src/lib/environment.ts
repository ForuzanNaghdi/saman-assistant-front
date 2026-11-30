/**
 * The deployment environment name, from VITE_ENVIRONMENT (set by the CI build
 * arg) or Vite's MODE. Used to decide whether local-development conveniences
 * such as generated `dev-*` identities are allowed.
 */
export function environmentName(): string {
  const raw =
    (import.meta.env.VITE_ENVIRONMENT as string | undefined) ||
    (import.meta.env.MODE as string | undefined) ||
    'development';
  return raw.trim().toLowerCase();
}

/**
 * True only for local development. Every other environment (stage, beta,
 * production) is "strict": a generated `dev-*` id is never accepted as an
 * authenticated identity there — the verified Keycloak `sub` is the only one.
 */
export function isLocalDevelopment(): boolean {
  const name = environmentName();
  return name === 'development' || name === 'develop' || name === 'local' || name === 'dev';
}

/** A generated local-development identity, e.g. `dev-1a2b3c4d5e6f`. */
export function isDevIdentity(value: string): boolean {
  return /^dev-/i.test(value.trim());
}
