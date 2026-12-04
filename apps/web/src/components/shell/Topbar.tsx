import { hasSection } from '@vision/core';
import { LogOut, Menu, Search } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SheetTrigger } from '@/components/ui/sheet';
import { toast } from '@/components/ui/toast';
import { useMe, useSignOut } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { assignedRoleLabel } from '@/lib/roles';
import { SEARCH_SCOPE } from '@/lib/search-scope';
import { initialsOf } from '@/lib/format';
import { NotificationsBell } from './NotificationsBell';
import { ThemeToggle } from './ThemeToggle';

function SearchBox() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const urlQuery = pathname === '/search' ? (params.get('q') ?? '') : '';
  const [query, setQuery] = useState(urlQuery);
  // On the search page the box shows the search being run, whoever changed it.
  useEffect(() => setQuery(urlQuery), [urlQuery]);
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    void navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
  };
  return (
    <form
      role="search"
      onSubmit={onSubmit}
      className="relative hidden min-w-0 max-w-md flex-1 sm:block"
    >
      <Search
        className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={SEARCH_SCOPE}
        aria-label={SEARCH_SCOPE}
        className="h-11 w-full rounded-full border border-input bg-card pl-11 pr-4 text-sm text-foreground placeholder:text-muted-foreground transition-[border-color] focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      />
    </form>
  );
}

function AccountMenu() {
  const { data: user } = useMe();
  const signOut = useSignOut();
  const navigate = useNavigate();
  if (!user) return null;

  const onSignOut = () =>
    signOut.mutate(undefined, {
      onSuccess: () => void navigate('/sign-in', { replace: true }),
      onError: () =>
        toast.error({
          title: 'Could not sign out',
          description: 'Check your connection and try again.',
        }),
    });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex h-11 items-center gap-3 rounded-full py-1 pl-1 pr-1 transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:pr-4"
        >
          <Avatar initials={initialsOf(user.name, user.email)} />
          <span className="sr-only">Account menu for </span>
          <span className="sr-only max-w-36 truncate text-sm font-medium sm:not-sr-only sm:block">
            {user.name}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate text-sm font-medium text-foreground">{user.name}</span>
          <span className="truncate font-normal">{user.email}</span>
          <span className="font-normal">{assignedRoleLabel(user.roles)}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut aria-hidden="true" /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BidEntry() {
  const { data: user } = useMe();
  const { pathname } = useLocation();
  if (!hasSection(user?.sections ?? [], 'bid')) return null;
  const onStudio = pathname === '/bids/studio';
  const here = !onStudio && (pathname === '/bids' || pathname.startsWith('/bids/'));
  return (
    <Link
      to="/bids"
      aria-current={here ? 'page' : undefined}
      className={cn(
        'order-last basis-full rounded-full px-4 py-2 text-center text-sm font-medium sm:order-none sm:basis-auto',
        here ? 'bg-primary text-primary-foreground' : 'bg-accent text-accent-foreground',
      )}
    >
      Bid Pipeline
    </Link>
  );
}

function StudioEntry() {
  const { data: user } = useMe();
  const { pathname } = useLocation();
  if (!hasSection(user?.sections ?? [], 'bid')) return null;
  const here = pathname === '/bids/studio';
  return (
    <Link
      to="/bids/studio"
      aria-current={here ? 'page' : undefined}
      className={cn(
        'order-last min-h-11 basis-full rounded-full px-4 py-2 text-center text-sm font-medium sm:order-none sm:basis-auto sm:whitespace-nowrap',
        here ? 'bg-primary text-primary-foreground' : 'bg-accent text-accent-foreground',
      )}
    >
      Landing page studio
    </Link>
  );
}

export function Topbar() {
  const { data: user } = useMe();
  const showBid = hasSection(user?.sections ?? [], 'bid');
  return (
    <header
      className={cn(
        'sticky top-0 z-20 flex flex-wrap items-center gap-3 border-b border-border bg-background/85 px-4 py-2 backdrop-blur-md sm:px-6 lg:px-10',
        showBid ? 'min-h-16' : 'h-16',
      )}
    >
      {/* A real trigger, so closing the sheet returns focus to this button. */}
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation">
          <Menu aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <BidEntry />
      <StudioEntry />
      <SearchBox />
      <Button asChild variant="ghost" size="icon" className="ml-auto sm:hidden">
        <Link to="/search" aria-label="Search">
          <Search aria-hidden="true" />
        </Link>
      </Button>
      <div className="flex items-center gap-1 sm:ml-auto">
        <NotificationsBell />
        <ThemeToggle />
        <AccountMenu />
      </div>
    </header>
  );
}
