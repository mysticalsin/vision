import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { canTakeFocus, placeFocus } from '@/components/admin/dialog-focus';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** The destructive look, for deletes and removals. */
  danger?: boolean;
  pending?: boolean;
  /** A server refusal, shown verbatim above the buttons. */
  error?: string | null;
  onConfirm: () => void;
  /**
   * Runs as the dialog closes. Call `preventDefault` to choose focus yourself.
   * Otherwise focus returns to the control that was active when the dialog opened.
   */
  onCloseAutoFocus?: (event: Event) => void;
}

/** One question, one consequence, two buttons. The dialog stays open while the request runs and when it fails. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = false,
  pending = false,
  error,
  onConfirm,
  onCloseAutoFocus,
}: ConfirmDialogProps) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const current = document.activeElement;
    if (current instanceof HTMLElement && current !== document.body) opener.current = current;
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          const target = opener.current;
          opener.current = null;
          if (!canTakeFocus(target)) return;
          event.preventDefault();
          placeFocus(target);
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="grid gap-2">{description}</div>
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
