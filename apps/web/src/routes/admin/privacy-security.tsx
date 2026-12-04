import {
  BUYER_ROOM_PURGE_NOTICE,
  noticeCookies,
  refusalErasesStoredEvents,
  SCOPE_DECISION_RETENTION_DAYS,
} from '@vision/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DomainsTab } from '@/components/admin/settings/DomainsTab';
import { RetentionTab } from '@/components/admin/settings/RetentionTab';
import { PageHeader } from '@/components/shell/PageHeader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ApiError, api } from '@/lib/api';
import { formatDateTimeWithZone, formatUtcDateTime } from '@/lib/format';
import { Button } from '@/components/ui/button';

interface PrivacySecurity {
  cookies: {
    banner: boolean;
    trackingWaitsForAllow: boolean;
    necessary: { name: string; purpose: string; lifetime: string }[];
  };
  consentRule: {
    refusalStopsFutureEvents: boolean;
    refusalErasesStoredEvents: boolean;
    adminCanDisable: boolean;
  };
  videoAccess: { emptyLockMeans: string; lockMeans: string };
  email: { normalises: boolean; maxCharacters: number };
  retention: {
    months: number;
    fixed: { data: string; period: string }[];
    purgeMode?: 'on' | 'off' | 'dry-run';
    purgeUnrecognised?: boolean;
    lastRun: {
      startedAt: number;
      endedAt: number;
      outcome: string;
      counts: Record<string, number>;
      failed?: string[];
    } | null;
  };
}

const COUNT_LABELS: Record<string, string> = {
  otpChallenges: 'Sign-in codes',
  sessions: 'Staff sessions',
  viewerSessions: 'Viewer sessions',
  rateLimits: 'Rate-limit rows',
  devOutbox: 'Outbox rows',
  viewEvents: 'View events',
  auditLog: 'Audit rows',
  readNotifications: 'Read notifications',
  viewersAnonymised: 'Viewers anonymised',
  shareRecipients: 'Invited addresses',
  endedShareSessions: 'Ended screening sessions',
  abandonedUploads: 'Abandoned uploads',
  questions: 'Buyer questions',
  entries: 'Calculator entries',
  opens: 'Calculator opens',
  briefs: 'Champion-brief text',
  clocks: 'Buyer clocks',
  buyerRoom: 'Buyer room',
  scopeDecisions: 'Scope decisions',
};

function tableName(key: string): string {
  return COUNT_LABELS[key] ?? key;
}

function ModeLine({
  mode,
  unrecognised,
}: {
  mode: PrivacySecurity['retention']['purgeMode'];
  unrecognised: boolean;
}) {
  const label = unrecognised
    ? 'Off, because the value was unrecognised'
    : mode === 'dry-run'
      ? 'Dry run'
      : mode === 'off'
        ? 'Off'
        : 'On';
  return <p>Purge mode: {label}.</p>;
}

function LastRetentionRun({ run }: { run: PrivacySecurity['retention']['lastRun'] }) {
  const purged = Object.entries(run?.counts ?? {}).filter(([, count]) => count > 0);
  const counts = purged.map(([key, count]) => `${tableName(key)} ${count}`).join('. ');
  const failed = (run?.failed ?? []).map(tableName).join(', ');
  const reading = run ? retentionPanelReading(run) : null;
  const when = run ? runTimes(run, reading?.showsEnded === true) : '';
  return (
    <section className="grid gap-2" aria-label="Last retention run">
      <h3 className="text-xl">Last recorded live run</h3>
      {!run ? <p>No retention run recorded yet.</p> : null}
      {reading?.status === 'ok' ? <p>{when} Outcome ok.</p> : null}
      {reading?.status === 'Interrupted' ? (
        <p role="alert" className="text-sm text-danger">
          Interrupted. {reading.message}. {failed ? `${failed}. ` : ''}
          {when}
        </p>
      ) : null}
      {reading?.status === 'Failed' ? (
        <p role="alert" className="text-sm text-danger">
          Failed. {failed ? `${failed}. ` : ''}
          {when}
        </p>
      ) : null}
      {run && counts ? <p>{counts}.</p> : null}
      {reading?.nothingPurged ? <p>Nothing was purged.</p> : null}
    </section>
  );
}

/** What the panel says about a stored run. An unfinished row is not an empty purge. */
export function retentionPanelReading(run: {
  outcome: string;
  startedAt: number;
  endedAt: number;
  counts: Record<string, number>;
}): {
  status: 'Interrupted' | 'ok' | 'Failed';
  message: string;
  nothingPurged: boolean;
  showsEnded: boolean;
} {
  const recorded = Object.values(run.counts).some((count) => count > 0);
  const open = run.outcome === 'running' || (run.outcome !== 'ok' && !recorded);
  if (open) {
    return {
      status: 'Interrupted',
      message: 'Rows may have been deleted',
      nothingPurged: false,
      showsEnded: run.endedAt !== run.startedAt,
    };
  }
  const nothingPurged = run.outcome === 'ok' && !recorded;
  return {
    status: run.outcome === 'ok' ? 'ok' : 'Failed',
    message: nothingPurged ? 'Nothing was purged' : '',
    nothingPurged,
    showsEnded: true,
  };
}

function runTimes(run: { startedAt: number; endedAt: number }, showEnded: boolean): string {
  const started = `Started ${formatUtcDateTime(run.startedAt)}.`;
  if (!showEnded) return started;
  return `${started} Ended ${formatUtcDateTime(run.endedAt)}.`;
}

const PARTS = [
  { value: 'cookies', label: 'Cookies' },
  { value: 'video-access', label: 'Video access' },
  { value: 'staff-access', label: 'Staff access' },
  { value: 'email', label: 'Email checks' },
  { value: 'retention', label: 'Retention' },
  { value: 'consent', label: 'Consent records' },
  { value: 'audit', label: 'Audit log' },
] as const;

type Part = (typeof PARTS)[number]['value'];
const isPart = (value: string | null): value is Part => PARTS.some((part) => part.value === value);

function groupPeriods(fixed: { data: string; period: string }[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const item of fixed) {
    const names = grouped.get(item.period) ?? [];
    names.push(item.data);
    grouped.set(item.period, names);
  }
  return grouped;
}

const FACTS: PrivacySecurity = {
  cookies: {
    banner: false,
    trackingWaitsForAllow: true,
    necessary: noticeCookies('otp').map((cookie) => ({ ...cookie })),
  },
  consentRule: {
    refusalStopsFutureEvents: true,
    refusalErasesStoredEvents: refusalErasesStoredEvents(),
    adminCanDisable: false,
  },
  videoAccess: {
    emptyLockMeans: 'anyone with the link',
    lockMeans: 'exact domains, plus invited addresses',
  },
  email: { normalises: true, maxCharacters: 254 },
  retention: {
    months: 24,
    fixed: [
      { data: 'sign-in codes', period: '24 hours' },
      { data: 'read notifications', period: '90 days' },
      { data: 'buyer questions', period: BUYER_ROOM_PURGE_NOTICE },
      { data: 'calculator entries', period: BUYER_ROOM_PURGE_NOTICE },
      { data: 'champion-brief text', period: BUYER_ROOM_PURGE_NOTICE },
      { data: 'scope decisions', period: `${SCOPE_DECISION_RETENTION_DAYS} days` },
    ],
    lastRun: null,
  },
};

export default function PrivacySecurityPage({ headingLevel = 1 }: { headingLevel?: 1 | 2 }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('part');
  const part: Part = isPart(requested) ? requested : 'cookies';
  const [consentCursor, setConsentCursor] = useState<string | null>(null);
  const privacy = useQuery({
    queryKey: ['admin', 'privacy-security'],
    queryFn: ({ signal }) => api<PrivacySecurity>('/api/admin/privacy-security', { signal }),
    placeholderData: FACTS,
  });
  const consents = useQuery({
    queryKey: ['admin', 'privacy-security', 'consents', consentCursor],
    queryFn: ({ signal }) => {
      const search = new URLSearchParams();
      if (consentCursor) search.set('cursor', consentCursor);
      const query = search.size === 0 ? '' : `?${search}`;
      return api<{
        items: {
          id: string;
          decidedAt: number;
          analytics: boolean;
          policyVersion: string;
          shareTitle: string | null;
          email?: string;
        }[];
        nextCursor: string | null;
      }>(`/api/admin/privacy-security/consents${query}`, { signal });
    },
    enabled: part === 'consent',
  });
  const facts = privacy.data ?? FACTS;

  return (
    <>
      <PageHeader title="Privacy and security" level={headingLevel} />
      <Tabs
        value={part}
        onValueChange={(next) => {
          const search = new URLSearchParams(params);
          if (next === 'cookies') search.delete('part');
          else search.set('part', next);
          setParams(search, { replace: true });
        }}
      >
        <div className="max-w-full min-w-0 overflow-x-auto">
          <TabsList aria-label="Privacy and security" className="w-max">
            {PARTS.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value="cookies">
          <section className="grid gap-3">
            <h2 className="text-xl">Cookies</h2>
            {facts.cookies.banner ? null : <p>There is no cookie banner.</p>}
            <p>There are no tracking cookies.</p>
            {facts.cookies.trackingWaitsForAllow ? <p>Watch tracking waits for Allow.</p> : null}
            <ul className="grid gap-2">
              {facts.cookies.necessary.map((cookie) => (
                <li key={cookie.name}>
                  {cookie.name}: {cookie.purpose}. {cookie.lifetime}.
                </li>
              ))}
            </ul>
            {facts.consentRule.refusalStopsFutureEvents ? (
              <p>No, thanks stops future tracking.</p>
            ) : null}
            {facts.consentRule.refusalErasesStoredEvents ? (
              <p>No, thanks erases that viewer's past watch history.</p>
            ) : (
              <p>Erasure of past watch history arrives with the consent change.</p>
            )}
            {facts.consentRule.adminCanDisable ? null : (
              <p>An administrator cannot turn this ask off.</p>
            )}
          </section>
        </TabsContent>

        <TabsContent value="video-access">
          <section className="grid gap-3">
            <h2 className="text-xl">Video access</h2>
            <p>An empty domain lock means {facts.videoAccess.emptyLockMeans}.</p>
            <p>A domain lock means {facts.videoAccess.lockMeans}.</p>
            <p>The list is edited on the screening.</p>
          </section>
        </TabsContent>

        <TabsContent value="staff-access">
          <DomainsTab />
        </TabsContent>

        <TabsContent value="email">
          <section className="grid gap-3">
            <h2 className="text-xl">Email checks</h2>
            <p>
              An address is trimmed and lowercased
              {facts.email.normalises ? '' : ' is not normalised'} and must be a valid email of at
              most {facts.email.maxCharacters} characters.
            </p>
          </section>
        </TabsContent>

        <TabsContent value="retention">
          <RetentionTab />
          <ul className="mt-6 grid gap-2">
            {[...groupPeriods(facts.retention.fixed)].map(([period, names]) => (
              <li key={period}>
                {names.join(', ')}: {period}
              </li>
            ))}
          </ul>
          <div className="mt-6 grid gap-3">
            <ModeLine
              mode={facts.retention.purgeMode}
              unrecognised={facts.retention.purgeUnrecognised === true}
            />
            {privacy.isError ? (
              <div className="grid gap-3">
                <p role="alert" className="text-sm text-danger">
                  {privacy.error instanceof ApiError && privacy.error.status === 0
                    ? 'You are offline. The retention run could not be loaded.'
                    : 'The retention run could not be loaded.'}
                </p>
                <Button type="button" variant="secondary" onClick={() => void privacy.refetch()}>
                  Retry
                </Button>
              </div>
            ) : privacy.isPlaceholderData || privacy.isPending ? (
              <p>Loading the retention run.</p>
            ) : (
              <LastRetentionRun run={facts.retention.lastRun ?? null} />
            )}
          </div>
        </TabsContent>

        <TabsContent value="consent">
          <section className="grid gap-3">
            <h2 className="text-xl">Consent records</h2>
            {consents.data && consents.data.items.length === 0 ? <p>No choices yet.</p> : null}
            {consents.data && consents.data.items.length > 0 ? (
              <ul className="grid gap-2">
                {consents.data.items.map((item) => (
                  <li key={item.id}>
                    {item.email ?? 'Viewer'} · {item.analytics ? 'Allow' : 'No, thanks'} ·{' '}
                    {item.policyVersion} · {item.shareTitle} ·{' '}
                    <span>{formatDateTimeWithZone(item.decidedAt)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {consents.data?.nextCursor ? (
              <Button
                type="button"
                onClick={() => setConsentCursor(consents.data?.nextCursor ?? null)}
              >
                Next
              </Button>
            ) : null}
          </section>
        </TabsContent>

        <TabsContent value="audit">
          <section className="grid gap-3">
            <h2 className="text-xl">Audit log</h2>
            <Link to="/admin/audit">Audit log</Link>
          </section>
        </TabsContent>
      </Tabs>
    </>
  );
}
