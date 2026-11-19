import type { Role } from '@vision/core';

export interface StaffUser {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  /** Sections granted by the user's roles. Access checks use this, not `role`. */
  sections: readonly string[];
  /** Role rows the person holds. The account menu shows these names. */
  roles: readonly { id: string; name: string }[];
}

export interface Viewer {
  id: string;
  shareId: string;
  email: string;
}

/** Hono environment shared by every middleware and route. */
export interface AppEnv {
  Variables: {
    /** Client network prefix (IPv4 /24 or IPv6 /48), or `unknown`. */
    ipPrefix: string;
    /** Set by the staff session middleware. */
    user?: StaffUser;
    /** Set by the viewer session middleware. */
    viewer?: Viewer;
  };
}
