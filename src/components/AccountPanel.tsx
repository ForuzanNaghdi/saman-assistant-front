import type { AccountInfo } from '../auth/AuthService';

interface AccountPanelProps {
  /** The verified organizational account. */
  account: AccountInfo | null;
  onLogout: () => void;
}

/**
 * Sidebar account card. Shows the verified username from the token
 * (`preferred_username`) over the stable `sub`-derived identity. Logout is
 * always available here.
 */
export function AccountPanel({ account, onLogout }: AccountPanelProps) {
  const displayName = account ? account.name : 'کاربر مهمان';
  const detail = account ? account.username : 'شناسهٔ آزمایشی این مرورگر';
  const initial = displayName.trim().charAt(0) || '؟';

  return (
    <div className={`account${account ? '' : ' account-guest'}`}>
      <span className="account-avatar" aria-hidden="true">
        {initial}
      </span>

      <span className="account-info">
        <span className="account-name">{displayName}</span>
        <span className="account-username" dir={account ? 'ltr' : undefined}>
          {detail}
        </span>
      </span>

      <button type="button" className="account-logout" onClick={onLogout}>
        خروج
      </button>
    </div>
  );
}
