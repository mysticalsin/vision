import { Sparkles, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useSettings } from '@/lib/portal';

const PROVIDER_LABEL: Record<string, string> = {
  'workers-ai': 'Workers AI',
  fake: 'Local provider',
};

/** The AI provider is fixed by configuration: this tab only says which one is in use. */
export function AiTab() {
  const settings = useSettings();
  return (
    <section aria-labelledby="ai-title" className="grid gap-6">
      <div>
        <h2 id="ai-title" className="text-xl">
          AI provider
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          The AI writes summaries and chapters, transcribes speech and reads on-screen text. Speech,
          on-screen text and a few frames from each video are sent to our AI provider when the video
          is prepared. The provider is set when Vision is deployed and cannot be changed here.
        </p>
      </div>
      {settings.isPending ? (
        <Skeleton className="h-20 w-full max-w-md rounded-3xl" />
      ) : settings.isError ? (
        <div role="alert">
          <EmptyState
            icon={TriangleAlert}
            title="The AI provider could not be loaded"
            description="Check your connection, then try again."
            action={
              <Button onClick={() => void settings.refetch()} loading={settings.isFetching}>
                Try again
              </Button>
            }
          />
        </div>
      ) : (
        <div className="flex max-w-md items-center gap-4 rounded-3xl border border-border bg-card p-6">
          <span className="inline-flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <Sparkles className="size-5" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm text-muted-foreground">In use</p>
            <p className="text-base font-medium text-heading">
              {PROVIDER_LABEL[settings.data.aiProvider] ?? settings.data.aiProvider}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
