import { hasSection, sectionLabel, type Section } from '@vision/core';
import {
  Briefcase,
  Building2,
  ChartColumn,
  Clapperboard,
  FileText,
  Files,
  Film,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  Library,
  ListChecks,
  Lock,
  MonitorPlay,
  PenLine,
  ScrollText,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Upload,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** The section a person must hold to see this item. */
  section: Section;
  /** Match the path exactly (the Library home and the admin dashboard). */
  end?: boolean;
  /**
   * More route patterns this item's section gates. Not links.
   * Patterns are relative to the shell (`customers/:id`), and they take this item's section.
   */
  routes?: readonly string[];
}

export const STAFF_NAV: readonly NavItem[] = [
  {
    to: '/',
    label: 'Library',
    icon: Clapperboard,
    section: 'videos',
    end: true,
    routes: ['videos/:id'],
  },
  {
    to: '/customers',
    label: 'Customers',
    icon: Building2,
    section: 'videos',
    routes: ['customers/:id'],
  },
  { to: '/anonymised', label: 'Anonymised', icon: ShieldCheck, section: 'videos' },
  { to: '/search', label: 'Search', icon: Search, section: 'videos' },
  {
    to: '/screenings',
    label: 'My screenings',
    icon: MonitorPlay,
    section: 'shares',
    routes: ['screenings/new', 'screenings/:id'],
  },
  {
    to: '/documents',
    label: 'Documents',
    icon: Files,
    section: 'shares',
    routes: ['documents/new', 'documents/:id'],
  },
];

/**
 * Staff routes whose section comes from the nav, so a new link cannot ship without a gate.
 * `/` is not here: the library home sends someone without videos to their first section.
 */
export function staffRouteGates(): readonly { path: string; section: Section }[] {
  return STAFF_NAV.flatMap((item) => {
    const nested = (item.routes ?? []).map((path) => ({ path, section: item.section }));
    if (item.to === '/') return nested;
    return [{ path: item.to.slice(1), section: item.section }, ...nested];
  });
}

const SCREENINGS_TO = '/screenings';

function screeningsSection(): Section {
  const item = STAFF_NAV.find((entry) => entry.to === SCREENINGS_TO);
  if (!item) throw new Error('Staff nav has no screenings item');
  return item.section;
}

/** The same `hasSection` check the nav uses for My screenings. */
export function canOpenScreenings(sections: readonly string[] | null | undefined): boolean {
  return hasSection(sections, screeningsSection());
}

/**
 * A link into the staff screening pages, or null when this person cannot open them.
 * Any other href is returned unchanged. `/admin/screenings` is not one of these paths.
 */
export function screeningsHref(
  sections: readonly string[] | null | undefined,
  href: string | null,
): string | null {
  if (href === null) return null;
  const path = href.split(/[?#]/)[0] ?? href;
  if (path !== SCREENINGS_TO && !path.startsWith(`${SCREENINGS_TO}/`)) return href;
  return canOpenScreenings(sections) ? href : null;
}

export const BID_NAV: readonly NavItem[] = [
  { to: '/bids', label: sectionLabel('bid'), icon: Briefcase, section: 'bid', end: true },
  { to: '/bids/studio', label: 'Landing page studio', icon: PenLine, section: 'bid' },
  { to: '/bids/facts', label: 'Company facts', icon: FileText, section: 'bid' },
];

export const KNOWLEDGE_NAV: readonly NavItem[] = [
  { to: '/knowledge', label: sectionLabel('knowledge'), icon: Library, section: 'knowledge' },
];

export const ADMIN_NAV: readonly NavItem[] = [
  { to: '/admin', label: 'Dashboard', icon: LayoutDashboard, section: 'platform.admin', end: true },
  { to: '/admin/upload', label: 'Upload', icon: Upload, section: 'platform.admin' },
  { to: '/admin/review', label: 'Review queue', icon: ListChecks, section: 'platform.admin' },
  { to: '/admin/videos', label: 'Videos', icon: Film, section: 'platform.admin' },
  { to: '/admin/screenings', label: 'All screenings', icon: Share2, section: 'platform.admin' },
  {
    to: '/admin/documents',
    label: 'Documents & storage',
    icon: HardDrive,
    section: 'platform.admin',
  },
  { to: '/admin/analytics', label: 'Analytics', icon: ChartColumn, section: 'platform.admin' },
  { to: '/admin/users', label: 'Users', icon: Users, section: 'platform.admin' },
  { to: '/admin/settings', label: 'Settings', icon: Settings, section: 'platform.admin' },
  { to: '/admin/audit', label: 'Audit log', icon: ScrollText, section: 'platform.admin' },
  { to: '/admin/privacy', label: 'Privacy', icon: Lock, section: 'platform.admin' },
  { to: '/admin/access', label: 'Access', icon: KeyRound, section: 'access.admin' },
];

/** Primary and admin items the holder of `sections` may see. */
export function navFor(sections: readonly string[]): { primary: NavItem[]; admin: NavItem[] } {
  const allow = (item: NavItem) => hasSection(sections, item.section);
  return {
    primary: [...STAFF_NAV, ...BID_NAV, ...KNOWLEDGE_NAV].filter(allow),
    admin: ADMIN_NAV.filter(allow),
  };
}

/** Where someone without the library should land. Null when they belong on the library, or have no section. */
export function firstPlace(sections: readonly string[]): string | null {
  const nav = navFor(sections);
  if (nav.primary.some((item) => item.to === '/')) return null;
  return nav.primary[0]?.to ?? nav.admin[0]?.to ?? null;
}
