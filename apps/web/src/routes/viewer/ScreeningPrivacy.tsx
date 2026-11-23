import { useParams } from 'react-router';
import { PrivacyNoticeFull } from '@/components/viewer/PrivacyNotice';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { useViewerStorageGuard } from '@/lib/viewer-storage';
import { useViewerDocument, useViewerMeta } from '@/lib/viewer';

/** `/s/:token/privacy`: the full notice. Static text; only the contact address comes from the server's settings. */
export default function ScreeningPrivacy() {
  const { token = '' } = useParams();
  useViewerDocument();
  useViewerStorageGuard();
  const meta = useViewerMeta();
  return (
    <ViewerShell>
      <article className="mx-auto grid w-full max-w-3xl gap-10 px-4 pb-16 sm:px-8">
        <header className="grid gap-3">
          <h1 className="text-balance text-4xl text-white sm:text-5xl">Privacy notice</h1>
          <p className="text-lg text-white/75">
            How Vision handles your data when you watch a Mantu screening.
          </p>
        </header>
        <PrivacyNoticeFull
          contact={meta.data?.privacyContactEmail ?? null}
          retentionMonths={meta.data?.retentionMonths ?? null}
          authProvider={meta.data?.authProvider ?? 'otp'}
        />
        <p>
          <a
            href={`/s/${token}`}
            className="text-white underline underline-offset-4 hover:text-yellow"
          >
            Back to the screening
          </a>
        </p>
      </article>
    </ViewerShell>
  );
}
