import { useEffect, type ReactNode, type Ref } from 'react';

export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  /** 2 when this title sits inside a page that already has its h1. */
  level?: 1 | 2;
  titleRef?: Ref<HTMLHeadingElement>;
}

/**
 * Nested headers (Settings, then the open tab) each used to remember the title they replaced.
 * Leaving the page unmounts both at once, and the inner cleanup ran last, writing
 * "Settings · Vision" onto the library and the sign-in page. The stack lets the header that
 * unmounts last reveal the one still on screen, or the base title when none remain.
 */
const titleStack: string[] = [];

/** Page title block: one h1 per page, optional lead line and actions on the right. */
export function PageHeader({ title, description, actions, level = 1, titleRef }: PageHeaderProps) {
  const Title = level === 2 ? 'h2' : 'h1';
  useEffect(() => {
    const next = `${title} · Vision`;
    titleStack.push(next);
    document.title = next;
    return () => {
      const index = titleStack.lastIndexOf(next);
      if (index !== -1) titleStack.splice(index, 1);
      document.title = titleStack[titleStack.length - 1] ?? 'Vision';
    };
  }, [title]);
  return (
    <header className="mb-8 flex min-w-0 max-w-full flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <Title
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
          className="min-w-0 break-words text-3xl leading-tight [overflow-wrap:anywhere] sm:text-4xl"
        >
          {title}
        </Title>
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
