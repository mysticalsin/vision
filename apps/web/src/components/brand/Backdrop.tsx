import { useLayoutEffect, type ReactNode } from 'react';
import { Capsule } from '@/components/ui/capsule';
import { cn } from '@/lib/cn';

/** Marks `html` while a hero page is mounted so the scrollbar gutter uses the hero, not the light canvas. */
const CANVAS = 'vx-backdrop';

/**
 * The dark Mantu surface used for sign-in, the viewer and standalone pages: dark gradient,
 * the fine-line wave at low opacity and two capsules cut by the page edges.
 * Always dark, whatever the staff theme: the `dark` class scopes the dark tokens to this subtree.
 */
export function Backdrop({ children, className }: { children: ReactNode; className?: string }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add(CANVAS);
    return () => root.classList.remove(CANVAS);
  }, []);

  return (
    <div
      className={cn(
        'dark relative isolate flex min-h-dvh flex-col overflow-hidden bg-(image:--gradient-hero) text-foreground',
        className,
      )}
    >
      <img
        src="/brand/wave.png"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute -right-1/4 top-1/2 -z-10 w-[140%] max-w-none -translate-y-1/2 opacity-[0.16] mix-blend-screen lg:-right-10 lg:w-[75%]"
      />
      <Capsule size="xl" tone="dark" className="-left-40 -top-24 -z-10 -rotate-[30deg]" />
      <Capsule
        size="lg"
        tone="purple"
        className="-bottom-16 -right-24 -z-10 -rotate-[18deg] opacity-20"
      />
      {children}
    </div>
  );
}
