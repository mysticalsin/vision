import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useQueryClient } from '@tanstack/react-query';
import { GripVertical, ListPlus, Pencil, Plus, Trash2 } from 'lucide-react';
import { useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import {
  focusAfterRowRemove,
  useDialogSuccessor,
} from '@/components/admin/dialog-focus';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useAdminMutation } from '@/lib/admin';
import { cn } from '@/lib/cn';
import { errorMessage, useTermActions, useTerms, type Term, type TermKind } from '@/lib/portal';

export interface TaxonomyTabProps {
  kind: TermKind;
  /** Singular and plural, lower case: "service line", "service lines". */
  noun: string;
  plural: string;
  /** What the list is used for, one sentence. */
  intro: string;
}

/** The new order as position patches: every term whose position is not its index in the list. */
export function positionChanges(ordered: readonly Pick<Term, 'id' | 'position'>[]) {
  return ordered.flatMap((t, index) =>
    t.position === index ? [] : [{ id: t.id, position: index }],
  );
}

function TermRow({
  term,
  onRename,
  onToggle,
  onRemove,
  markRemove,
  busy,
}: {
  term: Term;
  onRename: (name: string) => Promise<unknown>;
  onToggle: (active: boolean) => void;
  onRemove: (trigger: HTMLElement) => void;
  /** Marks the remove control for focus restore after a confirmed delete. */
  markRemove: boolean;
  busy: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: term.id,
  });
  const style: CSSProperties = { transform: CSS.Transform.toString(transform), transition };
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(term.name);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (name.trim() === term.name) return setEditing(false);
    try {
      await onRename(name.trim());
      setEditing(false);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn(
        'flex flex-wrap items-center gap-3 border-b border-border bg-card px-4 py-3 last:border-0',
        isDragging && 'relative z-10 rounded-2xl shadow-pop',
      )}
    >
      <button
        type="button"
        aria-label={`Reorder ${term.name}. Press space to pick up, arrow keys to move, space to drop.`}
        className="inline-flex size-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-4" aria-hidden="true" />
      </button>

      {editing ? (
        <form
          onSubmit={(e) => void save(e)}
          className="flex min-w-0 flex-1 flex-wrap items-start gap-2"
        >
          <div className="min-w-48 flex-1">
            <Input
              aria-label={`New name for ${term.name}`}
              value={name}
              maxLength={80}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setEditing(false);
                  setName(term.name);
                }
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `err-${term.id}` : undefined}
              className="h-10"
            />
            {error ? (
              <p id={`err-${term.id}`} role="alert" className="mt-1.5 text-sm text-danger">
                {error}
              </p>
            ) : null}
          </div>
          <Button type="submit" size="sm" disabled={name.trim() === ''}>
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setEditing(false);
              setName(term.name);
              setError(null);
            }}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <>
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-base font-medium',
              term.active ? 'text-heading' : 'text-muted-foreground',
            )}
          >
            {term.name}
          </span>
          {term.active ? null : <Badge>Inactive</Badge>}
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Rename ${term.name}`}
            onClick={() => setEditing(true)}
          >
            <Pencil aria-hidden="true" />
          </Button>
          <label className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <Switch
              checked={term.active}
              disabled={busy}
              onCheckedChange={onToggle}
              aria-label={`${term.name} is active`}
            />
            <span aria-hidden="true">{term.active ? 'Active' : 'Inactive'}</span>
          </label>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove ${term.name}`}
            onClick={(event) => onRemove(event.currentTarget)}
            className="text-danger"
            {...(markRemove ? { 'data-taxonomy-remove': '' } : {})}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </>
      )}
    </li>
  );
}

/** One of the three term lists: add, rename, reorder (drag or keyboard), activate and deactivate, remove. */
export function TaxonomyTab({ kind, noun, plural, intro }: TaxonomyTabProps) {
  const terms = useTerms(kind);
  const actions = useTermActions(kind);
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Term | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addFieldRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const removeSnapshot = useRef<{
    controls: HTMLElement[];
    index: number;
    opener: HTMLElement;
  } | null>(null);
  const deleteSuccessor = useDialogSuccessor();
  const restoreRemoveFocus = kind === 'use_case';

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const reorder = useAdminMutation(
    (changes: { id: string; position: number }[]) =>
      Promise.all(
        changes.map((c) =>
          api(`/api/admin/taxonomy/${kind}/${c.id}`, {
            method: 'PATCH',
            body: { position: c.position },
          }),
        ),
      ),
    { library: true },
  );

  const items = terms.data ?? [];

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((t) => t.id === active.id);
    const to = items.findIndex((t) => t.id === over.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(items, from, to);
    const changes = positionChanges(next);
    // Show the new order at once; the refetch after the save confirms it (or puts the old one back on failure).
    client.setQueryData(
      ['admin', 'taxonomy', kind],
      next.map((t, i) => ({ ...t, position: i })),
    );
    reorder.mutate(changes, {
      onError: (error) => {
        toast.error({ title: `Could not reorder the ${plural}`, description: errorMessage(error) });
        void client.invalidateQueries({ queryKey: ['admin', 'taxonomy', kind] });
      },
    });
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    setAddError(null);
    actions.create.mutate(
      { name: name.trim(), position: items.length },
      {
        onSuccess: () => {
          toast.success({ title: `Added ${name.trim()}` });
          setName('');
        },
        onError: (error) => setAddError(errorMessage(error)),
      },
    );
  };

  return (
    <section aria-labelledby={`${kind}-title`} className="grid gap-6">
      <div>
        <h2 ref={headingRef} id={`${kind}-title`} className="text-xl">
          {plural.charAt(0).toUpperCase() + plural.slice(1)}
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{intro}</p>
      </div>

      <form onSubmit={add} className="flex flex-wrap items-start gap-3">
        <div className="min-w-56 max-w-md flex-1">
          <Label htmlFor={`new-${kind}`}>New {noun}</Label>
          <Input
            ref={addFieldRef}
            id={`new-${kind}`}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={addError ? true : undefined}
            aria-describedby={addError ? `new-${kind}-error` : undefined}
          />
          {addError ? (
            <p id={`new-${kind}-error`} role="alert" className="mt-1.5 text-sm text-danger">
              {addError}
            </p>
          ) : null}
        </div>
        <Button
          type="submit"
          className="mt-[1.85rem]"
          loading={actions.create.isPending}
          disabled={name.trim() === ''}
        >
          <Plus aria-hidden="true" />
          Add {noun}
        </Button>
      </form>

      {terms.isPending ? (
        <Skeleton className="h-40 w-full rounded-3xl" />
      ) : terms.isError ? (
        <EmptyState
          icon={ListPlus}
          title={`The ${plural} could not be loaded`}
          description={terms.error.message}
          action={<Button onClick={() => void terms.refetch()}>Try again</Button>}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={ListPlus}
          title={`No ${plural} yet`}
          description={`Add the first ${noun} above. Videos can be labelled with it from the review screen.`}
        />
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((t) => t.id)} strategy={verticalListSortingStrategy}>
            <ul
              ref={listRef}
              aria-label={plural.charAt(0).toUpperCase() + plural.slice(1)}
              className="overflow-hidden rounded-3xl border border-border bg-card"
            >
              {items.map((term) => (
                <TermRow
                  key={term.id}
                  term={term}
                  markRemove={restoreRemoveFocus}
                  busy={actions.update.isPending}
                  onRename={(next) => actions.update.mutateAsync({ id: term.id, name: next })}
                  onToggle={(active) =>
                    actions.update.mutate(
                      { id: term.id, active },
                      {
                        onError: (error) =>
                          toast.error({
                            title: `Could not update ${term.name}`,
                            description: errorMessage(error),
                          }),
                      },
                    )
                  }
                  onRemove={(trigger) => {
                    if (restoreRemoveFocus) {
                      const list = trigger.closest('ul');
                      const controls = list
                        ? [...list.querySelectorAll<HTMLElement>('[data-taxonomy-remove]')]
                        : [];
                      removeSnapshot.current = {
                        controls,
                        index: controls.indexOf(trigger),
                        opener: trigger,
                      };
                    }
                    setRemoveError(null);
                    setRemoving(term);
                  }}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? noun}?`}
        description={
          <>
            <p>
              If no video uses it, it is deleted. If videos use it, it is made inactive instead:
              they keep their label, and it no longer appears in filters or when labelling a video.
            </p>
          </>
        }
        confirmLabel={`Remove ${noun}`}
        danger
        pending={actions.remove.isPending}
        error={removeError}
        {...(restoreRemoveFocus
          ? { onCloseAutoFocus: deleteSuccessor.onCloseAutoFocus }
          : {})}
        onConfirm={() => {
          if (!removing) return;
          actions.remove.mutate(removing.id, {
            onSuccess: (result) => {
              if (restoreRemoveFocus && !result.deactivated && removeSnapshot.current) {
                const shot = removeSnapshot.current;
                removeSnapshot.current = null;
                deleteSuccessor.arm(
                  focusAfterRowRemove(
                    shot.controls,
                    shot.index,
                    [addFieldRef.current, headingRef.current],
                    listRef.current,
                    [shot.opener, listRef.current],
                  ),
                );
              }
              toast.success({
                title: result.deactivated
                  ? `${removing.name} made inactive`
                  : `${removing.name} deleted`,
                ...(result.deactivated
                  ? { description: 'Videos that use it keep their label.' }
                  : {}),
              });
              setRemoving(null);
            },
            onError: (error) => setRemoveError(errorMessage(error)),
          });
        }}
      />
    </section>
  );
}
