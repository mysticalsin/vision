import { useEffect, type ReactNode } from 'react';

export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  /** 2 when this title sits inside a page that already has its h1. */
  level?: 1 | 2;
}

/** Page title block: one h1 per page, optional lead line and actions on the right. */
export function PageHeader({ title, description, actions, level = 1 }: PageHeaderProps) {
  const Title = level === 2 ? 'h2' : 'h1';
  useEffect(() => {
    const previous = document.title;
    document.title = `${title} · Vision`;
    return () => {
      document.title = previous;
    };
  }, [title]);
  return (
    <header className="mb-8 flex min-w-0 max-w-full flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <Title className="text-3xl leading-tight sm:text-4xl">{title}</Title>
        {description ? (
          <p className="mt-2 max-w-2xl text-base text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">{actions}</div>
      ) : null}
    </header>
  );
}
