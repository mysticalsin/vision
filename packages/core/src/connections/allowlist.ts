export type AllowlistCheck = { ok: true; origin: string } | { ok: false; message: string };

export type ServerUrlCheck =
  { ok: true; origin: string; url: string } | { ok: false; message: string };

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'localtest.me',
  'lvh.me',
  'metadata.google.internal',
  'metadata.goog',
]);

/** Suffixes that resolve to loopback, link-local, or caller-chosen addresses. Textual only. */
const REBIND_SUFFIXES = ['.nip.io', '.sslip.io', '.localtest.me', '.lvh.me', '.localhost'] as const;

/**
 * Private, loopback, link-local, CGNAT, multicast, and reserved IPv4 ranges.
 * Public addresses are not in this table; callers still reject every IP literal.
 */
export function blockedIpv4(host: string): boolean {
  const parts = host.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 255) return true;
  if (a >= 224) return true;
  return false;
}

/** True for a dotted IPv4 or a bracketed IPv6 literal, including ones that are not private. */
function isIpLiteral(hostname: string): boolean {
  if (hostname.includes(':')) return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

function ipv6Blocked(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '::' || host === '::1') return true;
  if (
    host.startsWith('fe80:') ||
    host.startsWith('fe8') ||
    host.startsWith('fe9') ||
    host.startsWith('fea') ||
    host.startsWith('feb')
  ) {
    return (
      host.startsWith('fe8') ||
      host.startsWith('fe9') ||
      host.startsWith('fea') ||
      host.startsWith('feb')
    );
  }
  if (host.startsWith('fc') || host.startsWith('fd')) return true;
  if (host.startsWith('ff')) return true;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
  if (mapped?.[1] && (blockedIpv4(mapped[1]) || isIpLiteral(mapped[1]))) return true;
  return host.includes(':');
}

function hostBlocked(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  // `localhost..` and `foo.nip.io..` keep an empty label. One trailing dot is not enough.
  if (host === '' || host.split('.').some((label) => label === '')) return true;
  if (BLOCKED_HOSTS.has(host) || REBIND_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  if (host.endsWith('.metadata.goog') || host.endsWith('.metadata.google.internal')) return true;
  if (host.includes(':') || host.startsWith('[')) return ipv6Blocked(host);
  // The range table runs before the blanket literal reject, so each arm is reachable.
  if (blockedIpv4(host) || isIpLiteral(host)) return true;
  return false;
}

interface ParsedAddress {
  origin: string;
  pathname: string;
  search: string;
  href: string;
}

function parseHttps(
  input: string,
): { ok: true; parsed: ParsedAddress } | { ok: false; message: string } {
  const trimmed = input.trim();
  // A single slash (`https:/host`) is a different address. Do not let the parser repair it.
  if (!/^https:\/\//i.test(trimmed)) {
    return { ok: false, message: 'The address must be https' };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, message: 'Enter an https address' };
  }
  if (url.protocol !== 'https:') return { ok: false, message: 'The address must be https' };
  // WHATWG drops an empty username (`https://@host`) and an empty query or fragment (`?` or `#`).
  // Reject those markers on the raw text so nothing with them is stored.
  const authority = trimmed.slice(trimmed.indexOf('//') + 2).split(/[/?#]/)[0] ?? '';
  if (authority.includes('@') || url.username !== '' || url.password !== '') {
    return { ok: false, message: 'The address must not contain a username or password' };
  }
  if (
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    url.search !== '' ||
    url.hash !== '' ||
    url.href.includes('?') ||
    url.href.includes('#')
  ) {
    return { ok: false, message: 'The address must not contain a query or a fragment' };
  }
  if (hostBlocked(url.hostname)) {
    return { ok: false, message: 'That address is not allowed' };
  }
  return {
    ok: true,
    parsed: {
      // protocol, hostname, and port from the parsed URL. The default port is omitted.
      origin: url.origin,
      pathname: url.pathname === '' ? '/' : url.pathname,
      search: url.search,
      href: url.href,
    },
  };
}

/** An allowlist row: https origin, no userinfo, no path, no IP, no private host. */
export function checkAllowlistOrigin(input: string): AllowlistCheck {
  const parsed = parseHttps(input);
  if (!parsed.ok) return parsed;
  const address = parsed.parsed;
  if (address.pathname !== '/' || address.search !== '') {
    return { ok: false, message: 'An allowlist entry is an origin, with no path' };
  }
  return { ok: true, origin: address.origin };
}

/** The saved server URL: https, no userinfo, and its origin is on the allowlist. */
export function checkServerUrl(input: string, allowlist: readonly string[]): ServerUrlCheck {
  const parsed = parseHttps(input);
  if (!parsed.ok) return parsed;
  const address = parsed.parsed;
  if (address.search !== '') {
    return { ok: false, message: 'The server address must not contain a query' };
  }
  if (!allowlist.includes(address.origin)) {
    return { ok: false, message: 'That host is not on the allowlist' };
  }
  return { ok: true, origin: address.origin, url: address.href };
}

function bareHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
}

function rebindingName(host: string): boolean {
  if (host === '' || host.split('.').some((label) => label === '')) return true;
  if (BLOCKED_HOSTS.has(host) || REBIND_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  return host.endsWith('.metadata.goog') || host.endsWith('.metadata.google.internal');
}

/** `::ffff:7f00:1` is the form the URL parser emits for an IPv4-mapped address. */
function mappedIpv4(host: string): string | null {
  const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (!match?.[1] || !match[2]) return null;
  const high = Number.parseInt(match[1], 16);
  const low = Number.parseInt(match[2], 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function pageIpv6Blocked(host: string): boolean {
  if (host === '::' || host === '::1') return true;
  if (/^fe[89ab]/i.test(host)) return true;
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff')) return true;
  const mapped = mappedIpv4(host);
  return mapped !== null && blockedIpv4(mapped);
}

/**
 * A host a visitor's browser must not be sent to. Loopback, private, link-local, metadata,
 * and rebinding names are dropped. A public address is kept, including a public IP literal.
 */
export function pageHostBlocked(hostname: string): boolean {
  const host = bareHost(hostname);
  if (rebindingName(host)) return true;
  if (host.includes(':')) return pageIpv6Blocked(host);
  return blockedIpv4(host);
}
