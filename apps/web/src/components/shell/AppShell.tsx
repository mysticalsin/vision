import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Toaster } from '@/components/ui/toast';
import { ReelTray } from '@/components/share/ReelTray';
import { useReel } from '@/lib/reel';
import { cn } from '@/lib/cn';
import { Sidebar, SidebarContent } from './Sidebar';
import { Topbar } from './Topbar';

export function PageSkeleton() {
  return (
    <div role="status" aria-live="polite" className="grid gap-6">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-5 w-96 max-w-full" />
      <Skeleton className="h-64 w-full rounded-3xl" />
    </div>
  );
}

/** Staff layout: sidebar (a sheet below 1024 px), top bar, skip link and the page outlet. */
export function AppShell() {
  const [navOpen, setNavOpen] = useState(false);
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const leftByLink = useRef(false);
  // Room for the floating reel tray so it never covers the end of a page.
  const reelCount = useReel().count;

  // After client-side navigation, move focus to the content so keyboard and screen reader users start there.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [pathname]);

  return (
    <div className="min-h-dvh">
      <a
        href="#main"
        className="fixed left-4 top-4 z-[60] -translate-y-24 rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground shadow-pop transition-transform focus:translate-y-0"
      >
        Skip to content
      </a>
      <Sidebar />
      <Sheet open={navOpen} onOpenChange={setNavOpen}>
        <SheetContent
          side="left"
          onCloseAutoFocus={(event) => {
            // Choosing a link ends in the new page: focus goes to its content, not back to the menu button.
            if (!leftByLink.current) return;
            leftByLink.current = false;
            event.preventDefault();
            main.current?.focus({ preventScroll: true });
          }}
        >
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">Move between Vision sections.</SheetDescription>
          <SidebarContent
            onNavigate={() => {
              leftByLink.current = true;
              setNavOpen(false);
            }}
          />
        </SheetContent>
        <div className="lg:pl-64">
          <Topbar />
          <main
            id="main"
            ref={main}
            tabIndex={-1}
            className={cn(
              'mx-auto w-full max-w-[90rem] px-4 py-8 outline-none sm:px-6 lg:px-10 lg:py-10',
              reelCount > 0 && 'pb-28 lg:pb-32',
            )}
          >
            <Suspense fallback={<PageSkeleton />}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      </Sheet>
      <Toaster />
      <ReelTray />
    </div>
  );
}
