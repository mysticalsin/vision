import type { ReactNode } from 'react';
import { Backdrop } from '@/components/brand/Backdrop';
import { Lockup } from '@/components/brand/Logo';
import { cn } from '@/lib/cn';

export interface ViewerShellProps {
  children: ReactNode;
  /** Right side of the header (who is watching). */
  headerEnd?: ReactNode;
  /** The full privacy notice of this screening; the footer links to it when the page knows the link. */
  privacyHref?: string;
  className?: string;
}

/**
 * The frame of every page a customer sees: dark cinematic backdrop, the Mantu logo top left, a footer. It holds no
 * staff navigation and no link into the staff app. The logo is not a link either.
 */
export function ViewerShell({ children, headerEnd, privacyHref, className }: ViewerShellProps) {
  return (
    <Backdrop>
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-6 sm:px-8 sm:py-8 xl:px-12">
        <Lockup tone="white" />
        {headerEnd}
      </header>
      <main id="main" className={cn('flex flex-1 flex-col', className)}>
        {children}
      </main>
      <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-6 text-xs text-white/70 sm:px-8 xl:px-12">
        <span>Mantu Group</span>
        {privacyHref ? (
          <a
            href={privacyHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-white underline underline-offset-4 hover:text-yellow"
          >
            Privacy notice
          </a>
        ) : null}
      </footer>
    </Backdrop>
  );
}
