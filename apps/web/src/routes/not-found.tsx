import { Compass } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { Backdrop } from '@/components/brand/Backdrop';
import { Lockup } from '@/components/brand/Logo';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

export function NotFoundPage({ embedded = false }: { embedded?: boolean }) {
  const { key } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (embedded) return;
    const frame = requestAnimationFrame(() => heading.current?.focus({ focusVisible: true }));
    return () => cancelAnimationFrame(frame);
  }, [embedded, key]);
  const home = (
    <Button asChild>
      <Link to="/">Go to the library</Link>
    </Button>
  );
  if (embedded) {
    return (
      <EmptyState
        icon={Compass}
        level={1}
        focusTitle
        focusKey={key}
        title="Page not found"
        description="This page does not exist, or you do not have access to it."
        action={home}
      />
    );
  }
  return (
    <Backdrop>
      <header className="px-6 py-8 sm:px-12">
        <Lockup tone="white" />
      </header>
      <main id="main" className="grid flex-1 place-items-center px-6 pb-24 text-center">
        <div className="grid max-w-md justify-items-center gap-5">
          <p className="text-sm font-medium uppercase tracking-widest text-yellow">Error 404</p>
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-4xl text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:text-5xl"
          >
            Page not found
          </h1>
          <p className="text-lg text-muted-foreground">
            This page does not exist, or the link has changed.
          </p>
          {home}
        </div>
      </main>
    </Backdrop>
  );
}

export default NotFoundPage;
