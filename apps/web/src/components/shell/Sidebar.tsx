import { NavLink } from 'react-router';
import { Lockup } from '@/components/brand/Logo';
import { cn } from '@/lib/cn';
import { useMe } from '@/lib/auth';
import { navFor, type NavItem } from './nav';

function NavGroup({
  items,
  onNavigate,
}: {
  items: readonly NavItem[];
  onNavigate?: (() => void) | undefined;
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
                'group flex h-10 items-center gap-3 rounded-full px-4 text-sm font-medium transition-colors duration-150 ease-standard',
                isActive
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-foreground hover:bg-accent hover:text-accent-foreground',
              )
            }
          >
            <Icon className="size-[1.125rem] shrink-0" aria-hidden="true" />
            {label}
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
  return (
    <div className="flex h-full flex-col gap-8 overflow-y-auto px-4 py-6">
      <div className="px-3">
        <Lockup />
      </div>
      <nav aria-label="Primary" className="grid gap-8">
        <NavGroup items={nav.primary} onNavigate={onNavigate} />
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
