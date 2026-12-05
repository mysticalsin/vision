/* Built on Radix Toast (MIT). sonner injects a <style> element at runtime, which Vision's CSP forbids. */
import * as ToastPrimitive from '@radix-ui/react-toast';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';

type Tone = 'default' | 'success' | 'error';

interface ToastItem {
  id: number;
  title: string;
  description?: string;
  tone: Tone;
}

interface ToastInput {
  title: string;
  description?: string;
}

let items: readonly ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function push(tone: Tone, input: ToastInput) {
  const item: ToastItem = { id: nextId++, tone, title: input.title };
  if (input.description !== undefined) item.description = input.description;
  items = [...items, item];
  emit();
}

function dismiss(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

/** Drops every open toast. Tests use this so one example does not leak into the next. */
export function clearToasts(): void {
  items = [];
  emit();
}

/** Shows a toast from anywhere (needs a mounted `<Toaster />`). */
export const toast = Object.assign((input: ToastInput) => push('default', input), {
  success: (input: ToastInput) => push('success', input),
  error: (input: ToastInput) => push('error', input),
});

const ICONS = { default: null, success: CircleCheck, error: CircleAlert } as const;

export function Toaster() {
  const current = useSyncExternalStore(
    subscribe,
    () => items,
    () => items,
  );
  const ui = (
    <ToastPrimitive.Provider swipeDirection="right" duration={5000} label="Notifications">
      {current.map((t) => {
        const Icon = ICONS[t.tone];
        return (
          <ToastPrimitive.Root
            key={t.id}
            defaultOpen
            onEscapeKeyDown={(event) => {
              // Escape outside the notice belongs to the reel, a menu, or a dialog.
              // Swallowing it here used to dismiss the notice as well.
              const target = event.target;
              const inNotice =
                target instanceof Element &&
                target.closest('[role="region"][aria-label^="Notifications"]') !== null;
              if (!inNotice) event.preventDefault();
            }}
            onOpenChange={(open) => {
              if (!open) window.setTimeout(() => dismiss(t.id), 200);
            }}
            className="vx-toast flex items-start gap-3 rounded-2xl border border-border bg-card p-4 pr-3 text-card-foreground shadow-pop"
          >
            {Icon ? (
              <Icon
                className={cn(
                  'mt-0.5 size-5 shrink-0',
                  t.tone === 'success' ? 'text-success-text' : 'text-danger',
                )}
                aria-hidden="true"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <ToastPrimitive.Title className="text-sm font-medium">{t.title}</ToastPrimitive.Title>
              {t.description ? (
                <ToastPrimitive.Description className="mt-1 text-sm text-muted-foreground">
                  {t.description}
                </ToastPrimitive.Description>
              ) : null}
            </div>
            <ToastPrimitive.Close
              aria-label="Dismiss"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-4" aria-hidden="true" />
            </ToastPrimitive.Close>
          </ToastPrimitive.Root>
        );
      })}
      {/* Fixed overlay, portaled to the body, so a toast never pushes the page. */}
      <ToastPrimitive.Viewport
        aria-live="polite"
        className={cn(
          'fixed top-20 right-4 z-[70] m-0 flex w-[min(24rem,calc(100vw-2rem))] list-none flex-col gap-3',
          // Empty, the list has no box. A focus ring on it is a stray line. With a toast, F8 needs the ring.
          current.length === 0 && 'pointer-events-none outline-none',
        )}
      />
    </ToastPrimitive.Provider>
  );
  if (typeof document === 'undefined') return ui;
  return createPortal(ui, document.body);
}
