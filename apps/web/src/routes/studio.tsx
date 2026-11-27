import { Link } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';

/** Studio is one section with two lanes. */
export default function StudioPage() {
  return (
    <>
      <PageHeader title="Studio" />
      <ul className="grid gap-3 sm:grid-cols-2">
        <li>
          <Link
            to="/studio/landings"
            className="block rounded-2xl border border-border px-5 py-6 text-xl hover:bg-accent"
          >
            Landing pages
          </Link>
        </li>
        <li>
          <Link
            to="/studio/documents"
            className="block rounded-2xl border border-border px-5 py-6 text-xl hover:bg-accent"
          >
            Documents
          </Link>
        </li>
      </ul>
    </>
  );
}
