import logoUrl from './saman-main-logo.webp';

interface SamanLogoProps {
  /** Extra classes appended after the base `saman-logo` class. */
  className?: string;
}

/**
 * نشان رسمی بیمهٔ سامان.
 * تصویر مربعی است و کل ظرف والد را پر می‌کند؛ اندازه، شعاع گوشه و سایه را
 * والد (`.brand-mark` در سایدبار و `.auth-brand-mark` در صفحهٔ ورود) تعیین
 * می‌کند. کنار متن برند رندر می‌شود، پس تزئینی است و اسکرین‌ریدر آن را
 * نمی‌خواند.
 */
export function SamanLogo({ className }: SamanLogoProps) {
  return (
    <img
      src={logoUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      className={className ? `saman-logo ${className}` : 'saman-logo'}
    />
  );
}
