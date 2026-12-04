/** Sections are fixed in code. A role grants a section or it does not. */

export const SECTIONS = [
  'videos',
  'shares',
  'bid',
  'bid.qualify',
  'bid.solution',
  'bid.pricing',
  'bid.pricing.approve',
  'bid.drafting',
  'bid.reviews',
  'bid.approve',
  'winloss',
  'knowledge',
  'access.admin',
  'platform.admin',
] as const;

export type Section = (typeof SECTIONS)[number];

/** The name a person sees. Ids stay as they are, including the ones migration 0010 stores. */
const SECTION_LABELS: Record<Section, string> = {
  videos: 'Videos',
  shares: 'Shares',
  bid: 'Bid Pipeline',
  'bid.qualify': 'Qualify',
  'bid.solution': 'Solution',
  'bid.pricing': 'Pricing',
  'bid.pricing.approve': 'Approve price',
  'bid.drafting': 'Drafting',
  'bid.reviews': 'Reviews',
  'bid.approve': 'Approve bid',
  winloss: 'Win and loss',
  knowledge: 'Knowledge',
  'access.admin': 'Access',
  'platform.admin': 'Platform',
};

export function sectionLabel(section: string): string {
  if (section in SECTION_LABELS) return SECTION_LABELS[section as Section];
  return section;
}

const SECTION_SET: ReadonlySet<string> = new Set(SECTIONS);

/** Stable ids for the seeded roles. Renaming a role does not change its id. */
export const ROLE_IDS = {
  admin: 'role_admin',
  manager: 'role_manager',
  bidManager: 'role_bid_manager',
  bidContributor: 'role_bid_contributor',
  pricingApprover: 'role_pricing_approver',
  reviewer: 'role_reviewer',
  director: 'role_director',
} as const;

export interface SeededRole {
  id: string;
  name: string;
  system: true;
  sections: readonly Section[];
}

export const SEEDED_ROLES: readonly SeededRole[] = [
  { id: ROLE_IDS.admin, name: 'Admin', system: true, sections: SECTIONS },
  { id: ROLE_IDS.manager, name: 'Manager', system: true, sections: ['videos', 'shares'] },
  {
    id: ROLE_IDS.bidManager,
    name: 'Bid manager',
    system: true,
    sections: [
      'bid',
      'bid.qualify',
      'bid.solution',
      'bid.pricing',
      'bid.drafting',
      'bid.reviews',
      'knowledge',
      'winloss',
    ],
  },
  {
    id: ROLE_IDS.bidContributor,
    name: 'Bid contributor',
    system: true,
    sections: ['bid', 'bid.solution', 'bid.drafting', 'knowledge'],
  },
  {
    id: ROLE_IDS.pricingApprover,
    name: 'Pricing approver',
    system: true,
    sections: ['bid', 'bid.pricing', 'bid.pricing.approve'],
  },
  { id: ROLE_IDS.reviewer, name: 'Reviewer', system: true, sections: ['bid', 'bid.reviews'] },
  {
    id: ROLE_IDS.director,
    name: 'Director',
    system: true,
    sections: ['bid', 'bid.qualify', 'bid.approve', 'knowledge', 'winloss'],
  },
];

/**
 * Platform admin may act for any section. Anyone else must hold that section.
 * An unknown section is denied.
 */
export function canActForSection(sections: readonly string[], section: string): boolean {
  return hasSection(sections, 'platform.admin') || hasSection(sections, section);
}

/** True only for a known section the holder actually has. Anything else is denied. */
export function hasSection(
  sections: readonly string[] | null | undefined,
  section: string,
): boolean {
  return SECTION_SET.has(section) && (sections?.includes(section) ?? false);
}

/**
 * Sections a role may hold, in the fixed order. Win and loss is dropped: that page does not exist,
 * so a save or a union must not keep the grant.
 */
export function normaliseRoleSections(sections: readonly string[]): Section[] {
  const held = new Set<string>();
  for (const section of sections) {
    if (section !== 'winloss' && SECTION_SET.has(section)) held.add(section);
  }
  return SECTIONS.filter((section) => section !== 'winloss' && held.has(section));
}

/** How many sections a role can hold. Admin keeps this many, and no more. */
export const GRANTABLE_SECTION_COUNT = SECTIONS.filter((section) => section !== 'winloss').length;

/**
 * Sections held across every role, in the fixed section order.
 * A name that is not a section is dropped, and so is win and loss.
 */
export function unionSections(lists: readonly (readonly string[])[]): Section[] {
  const held = new Set<string>();
  for (const list of lists) {
    for (const section of normaliseRoleSections(list)) held.add(section);
  }
  return SECTIONS.filter((section) => section !== 'winloss' && held.has(section));
}

/** The legacy column still means Admin or Manager. Every other stored role stays a member. */
export function legacyRoleFor(roleIds: readonly string[]): 'admin' | 'member' {
  return roleIds.includes(ROLE_IDS.admin) ? 'admin' : 'member';
}
