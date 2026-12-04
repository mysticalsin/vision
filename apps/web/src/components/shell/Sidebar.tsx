import { NavLink } from 'react-router';
import { Lockup } from '@/components/brand/Logo';
import { cn } from '@/lib/cn';
import { useMe } from '@/lib/auth';
import { navFor, type NavItem } from './nav';

function NavGroup({
  items,
  onNavigate,
  tone = 'plain',
}: {
  items: readonly NavItem[];
  onNavigate?: (() => void) | undefined;
  tone?: 'plain' | 'bid';
}) {
  return (
    <ul className="grid gap-0.5">
      {items.map(({ to, label, icon: Icon, end }) => (
        <li key={to}>
          <NavLink
            to={to}
            end={end ?? false}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                tone === 'bid'
                  ? 'group flex min-h-12 items-center gap-3 rounded-full px-4 py-2 text-base font-medium text-white transition-colors duration-150 ease-standard'
                  : 'group flex h-10 items-center gap-3 rounded-full px-4 text-sm font-medium transition-colors duration-150 ease-standard',
                tone === 'bid'
                  ? isActive
                    ? 'bg-white/20'
                    : 'hover:bg-white/10'
                  : isActive
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-foreground hover:bg-accent hover:text-accent-foreground',
              )
            }
          >
            <Icon className="size-[1.125rem] shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words text-left">{label}</span>
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

/** Navigation shared by the desktop sidebar and the mobile sheet. */
export function SidebarContent({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const { data: user } = useMe();
  const nav = navFor(user?.sections ?? []);
  const bids = nav.primary.filter((item) => item.section === 'bid');
  const primary = nav.primary.filter((item) => item.section !== 'bid');
  return (
    <div className="flex h-full flex-col gap-8 overflow-y-auto px-4 py-6">
      <div className="px-3">
        <Lockup />
      </div>
      <nav aria-label="Primary" className="grid gap-6">
        {bids.length > 0 ? (
          <section
            aria-label="Bids"
            className="grid gap-1 rounded-3xl bg-primary p-2 text-primary-foreground shadow-sm"
          >
            <p className="px-4 pb-0 pt-3 text-xs font-medium uppercase tracking-[0.16em] text-white/80">
              Bids
            </p>
            <p className="px-4 pb-2 text-sm leading-snug text-white">Open Bid Pipeline</p>
            <NavGroup items={bids} onNavigate={onNavigate} tone="bid" />
          </section>
        ) : null}
        {primary.length > 0 ? <NavGroup items={primary} onNavigate={onNavigate} /> : null}
        {nav.admin.length > 0 ? <NavGroup items={nav.admin} onNavigate={onNavigate} /> : null}
      </nav>
    </div>
  );
}

export function Sidebar() {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-border bg-card lg:block">
      <SidebarContent />
    </aside>
  );
}
