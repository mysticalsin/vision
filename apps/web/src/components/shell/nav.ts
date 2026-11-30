import { hasSection, sectionLabel, type Section } from '@vision/core';
import {
  Briefcase,
  Building2,
  ChartColumn,
  Clapperboard,
  FileText,
  Film,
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
}

export const STAFF_NAV: readonly NavItem[] = [
  { to: '/', label: 'Library', icon: Clapperboard, section: 'videos', end: true },
  { to: '/customers', label: 'Customers', icon: Building2, section: 'videos' },
  { to: '/anonymised', label: 'Anonymised', icon: ShieldCheck, section: 'videos' },
  { to: '/search', label: 'Search', icon: Search, section: 'videos' },
  { to: '/screenings', label: 'My screenings', icon: MonitorPlay, section: 'shares' },
];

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
