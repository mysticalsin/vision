import { SESSION_ABSOLUTE_MS, SESSION_IDLE_MS } from './sessions.js';
import { VIEWER_SESSION_MAX_MS } from './viewer.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** One cookie, named the same way in the viewer notice, the admin API, and the written notice. */
export interface NoticeCookie {
  name: string;
  purpose: string;
  lifetime: string;
}

/** How sign-in codes are sent. Only `cloudflare-access` sets a provider cookie. */
export type NoticeAuthProvider = 'otp' | 'cloudflare-access';

const STAFF_COOKIE: NoticeCookie = {
  name: '__Host-vision_session',
  purpose: 'Staff session',
  lifetime: `${SESSION_ABSOLUTE_MS / DAY_MS} days, or ${SESSION_IDLE_MS / HOUR_MS} hours idle`,
};

const VIEWER_COOKIE: NoticeCookie = {
  name: '__Host-vision_viewer',
  purpose: 'Viewer session',
  lifetime: `Until the screening ends, or ${VIEWER_SESSION_MAX_MS / DAY_MS} days`,
};

const SIGN_IN_COOKIE: NoticeCookie = {
  name: "Our sign-in provider's cookie",
  purpose: 'Sign-in',
  lifetime: 'Kept for as long as our sign-in provider is configured to keep it',
};

/**
 * The one cookie list. The sign-in provider's cookie is included only when that provider sends the code.
 * No host name.
 */
export function noticeCookies(provider: NoticeAuthProvider): readonly NoticeCookie[] {
  return provider === 'cloudflare-access'
    ? [STAFF_COOKIE, VIEWER_COOKIE, SIGN_IN_COOKIE]
    : [STAFF_COOKIE, VIEWER_COOKIE];
}

export function cookieSentence(cookie: NoticeCookie): string {
  return `${cookie.name}: ${cookie.purpose}. ${cookie.lifetime}.`;
}

/** Nothing is written in the viewer's browser until they click Allow, and a refusal removes it. */
export const BROWSER_STORE_RULE =
  'Nothing is saved in this browser until you click Allow. No, thanks or a withdrawal removes it. The viewer session cookie stays.';

/** Keys this browser keeps. They are not cookies and they are not sent as a session. */
export interface BrowserStore {
  key: string;
  purpose: string;
}

export const BROWSER_STORES: readonly BrowserStore[] = [
  {
    key: 'vision.watched',
    purpose:
      'How far you got in a video during this visit. It stays in this browser and is not sent to us.',
  },
  {
    key: 'vision.reel',
    purpose:
      'The videos you picked for a reel during this visit. It stays in this browser and is not sent to us.',
  },
  {
    key: 'vision-theme',
    purpose: 'The light or dark theme for staff pages. It stays in this browser.',
  },
  {
    key: 'vision.uploads',
    purpose: 'Where an interrupted staff upload should resume. It stays in this browser.',
  },
];
