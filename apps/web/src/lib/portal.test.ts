import { describe, expect, it } from 'vitest';
import { auditTarget } from './audit-links';
import { describeNotification } from './notification-text';
import { barWidths } from '@/components/admin/RankedList';
import { addAlias, MAX_ALIASES, MAX_ALIAS_LENGTH } from '@/components/admin/settings/AliasEditor';
import { matchesCustomer } from '@/components/admin/settings/CustomersTab';
import { accountCountPhrase, accountsOn } from '@/components/admin/settings/DomainsTab';
import { parseMonths } from '@/components/admin/settings/RetentionTab';
import { positionChanges } from '@/components/admin/settings/TaxonomyTab';
import { confirmsEmail, normalisedEmail } from '@/routes/admin/privacy';
import { copyFor, matchesUser } from '@/routes/admin/users';
import { localDayStart } from './portal';
import { isErasedViewer } from './shares';

describe('positionChanges', () => {
  it('lists only the terms whose position differs from their place in the list', () => {
    const list = [
      { id: 'a', position: 0 },
      { id: 'b', position: 2 },
      { id: 'c', position: 1 },
    ];
    expect(positionChanges(list)).toEqual([
      { id: 'b', position: 1 },
      { id: 'c', position: 2 },
    ]);
  });

  it('renumbers terms that share a position (as seeded rows can)', () => {
    expect(
      positionChanges([
        { id: 'a', position: 0 },
        { id: 'b', position: 0 },
        { id: 'c', position: 0 },
      ]),
    ).toEqual([
      { id: 'b', position: 1 },
      { id: 'c', position: 2 },
    ]);
  });
});

describe('addAlias', () => {
  it('trims and appends', () => {
    expect(addAlias(['Acme'], '  ACME Ltd ')).toEqual({ ok: true, list: ['Acme', 'ACME Ltd'] });
  });

  it('refuses empty, too long, duplicate (ignoring case) and a full list, with the reason', () => {
    expect(addAlias([], '   ')).toMatchObject({ ok: false });
    expect(addAlias([], 'x'.repeat(MAX_ALIAS_LENGTH + 1))).toMatchObject({
      ok: false,
      reason: expect.stringContaining('120'),
    });
    expect(addAlias(['Acme'], 'acme')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('already'),
    });
    const full = Array.from({ length: MAX_ALIASES }, (_, i) => `a${i}`);
    expect(addAlias(full, 'one more')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('20'),
    });
    expect(addAlias([], 'x'.repeat(MAX_ALIAS_LENGTH))).toMatchObject({ ok: true });
  });
});

describe('list filters', () => {
  it('matches customers by name or alias', () => {
    const c = { name: 'Acme Logistics', aliases: ['ACME', 'Acme GmbH'] };
    expect(matchesCustomer(c, 'logis')).toBe(true);
    expect(matchesCustomer(c, 'gmbh')).toBe(true);
    expect(matchesCustomer(c, 'globex')).toBe(false);
    expect(matchesCustomer(c, '  ')).toBe(true);
    expect(matchesCustomer({ name: 'QA José', aliases: [] }, 'jose')).toBe(true);
    expect(matchesCustomer({ name: 'Acme', aliases: ['Société'] }, 'societe')).toBe(true);
  });

  it('matches users by name or email', () => {
    const u = { name: 'Jane Doe', email: 'jane@mantu.com' };
    expect(matchesUser(u, 'DOE')).toBe(true);
    expect(matchesUser(u, 'mantu.com')).toBe(true);
    expect(matchesUser(u, 'bob')).toBe(false);
    expect(matchesUser({ name: 'José Silva', email: 'jose@mantu.com' }, 'jose')).toBe(true);
  });

  it('says disabling stops their screenings, and nothing more', () => {
    const user = {
      id: 'u1',
      name: 'Ada Lovelace',
      email: 'ada@mantu.com',
      role: 'member' as const,
      createdAt: 0,
      lastLoginAt: null,
      disabledAt: null,
    };
    const body = copyFor({ user, change: { kind: 'disabled', to: true } }).body;
    // One fact: disabling revokes live screenings. Enabling does not restore them.
    expect(body).toBe('Their screenings stop.');
  });

  it('counts the accounts on a domain, not on a domain that merely ends the same way', () => {
    const staff = [{ email: 'a@mantu.com' }, { email: 'b@MANTU.com' }, { email: 'c@notmantu.com' }];
    expect(accountsOn('mantu.com', staff)).toBe(2);
  });

  it('uses the singular when a domain has one account', () => {
    expect(accountCountPhrase(0)).toBe('0 accounts');
    expect(accountCountPhrase(1)).toBe('1 account');
    expect(accountCountPhrase(2)).toBe('2 accounts');
  });
});

describe('parseMonths', () => {
  it('accepts whole months from 1 to 60 only', () => {
    expect(parseMonths('1')).toBe(1);
    expect(parseMonths('60')).toBe(60);
    for (const bad of ['0', '61', '-3', '2.5', '', 'abc', '1e1'])
      expect(parseMonths(bad)).toBeNull();
  });
});

describe('barWidths', () => {
  it('scales to the largest value', () => {
    expect(barWidths([10, 5, 0])).toEqual([100, 50, 0]);
    expect(barWidths([0, 0])).toEqual([0, 0]);
    expect(barWidths([])).toEqual([]);
  });
});

describe('privacy email', () => {
  it('normalises case and spaces, rejects non-addresses', () => {
    expect(normalisedEmail('  Pat@Client.COM ')).toBe('pat@client.com');
    expect(normalisedEmail('pat')).toBe('pat');
    expect(normalisedEmail('İ@example.test')).toBe('i\u0307@example.test');
    expect(normalisedEmail('')).toBeNull();
  });

  it('confirms only the same address', () => {
    expect(confirmsEmail('pat@client.com', 'PAT@client.com ')).toBe(true);
    expect(confirmsEmail('pat@client.com', 'pat@client.co')).toBe(false);
    expect(confirmsEmail('pat@client.com', '')).toBe(false);
  });

  it('accepts 1024 sharp S, which folds longer than 1024', () => {
    expect(normalisedEmail('ß'.repeat(1024))).toBe('ss'.repeat(1024));
    expect(normalisedEmail('İ'.repeat(513))).toBe('i\u0307'.repeat(513));
    expect(normalisedEmail('a'.repeat(1025))).toBeNull();
    expect(confirmsEmail('ß'.repeat(1024), 'ß'.repeat(1024))).toBe(true);
    expect(confirmsEmail('ss'.repeat(1024), 'ß'.repeat(1024))).toBe(true);
  });
});

describe('auditTarget', () => {
  it('links to where the target lives', () => {
    expect(auditTarget('video', 'V1', null)).toEqual({ label: 'Video', to: '/admin/videos/V1' });
    expect(auditTarget('share', 'S1', null)).toEqual({ label: 'Screening', to: '/screenings/S1' });
    expect(auditTarget('video_version', 'X', { videoId: 'V9' })?.to).toBe('/admin/videos/V9');
    expect(auditTarget('taxonomy_term', 'T', { kind: 'offer' })?.to).toBe(
      '/admin/settings?tab=offers',
    );
    expect(auditTarget('customer', 'C', null)?.to).toBe('/admin/settings?tab=customers');
  });

  it('does not build a link from an id that is not safe in a path', () => {
    expect(auditTarget('video', '../x?y#z', null)?.to).toBe('/admin/videos/..%2Fx%3Fy%23z');
  });

  it('has no link for records without a page, and none at all without a type', () => {
    expect(auditTarget('detection', 'D', null)).toEqual({ label: 'Detection', to: null });
    expect(auditTarget('video_version', 'X', null)?.to).toBeNull();
    expect(auditTarget(null, null, null)).toBeNull();
  });
});

describe('describeNotification', () => {
  it('sends each kind where the brief says', () => {
    expect(
      describeNotification({ kind: 'version_ready', payload: { videoId: 'V1', versionId: 'W' } })
        .to,
    ).toBe('/admin/review/V1');
    expect(describeNotification({ kind: 'version_failed', payload: { videoId: 'V1' } }).to).toBe(
      '/admin/videos/V1',
    );
    expect(describeNotification({ kind: 'share_flagged', payload: { shareId: 'S1' } }).to).toBe(
      '/screenings/S1',
    );
    const forwarded = describeNotification({
      kind: 'share_forwarded',
      payload: { shareId: 'S2', email: 'pat@client.com' },
    });
    expect(forwarded.to).toBe('/screenings/S2');
    expect(forwarded.text).toContain('pat@client.com');
  });

  it('encodes an id before putting it in the path', () => {
    expect(
      describeNotification({ kind: 'version_failed', payload: { videoId: 'a/b?c#d' } }).to,
    ).toBe('/admin/videos/a%2Fb%3Fc%23d');
    expect(describeNotification({ kind: 'share_flagged', payload: { shareId: 's/1?x' } }).to).toBe(
      '/screenings/s%2F1%3Fx',
    );
  });

  it('still shows a kind it does not know, without a link', () => {
    expect(describeNotification({ kind: 'something_new', payload: null })).toEqual({
      text: 'You have a new notification.',
      to: null,
    });
  });
});

describe('isErasedViewer', () => {
  it('recognises the erase marker, never a real address', () => {
    expect(isErasedViewer('erased')).toBe(true);
    expect(isErasedViewer('erased:01J0')).toBe(true);
    expect(isErasedViewer('pat@client.com')).toBe(false);
  });
});

describe('localDayStart', () => {
  it('keeps local midnight of a real day and drops a day that does not exist', () => {
    expect(localDayStart('2026-12-01')).toBe(new Date(2026, 11, 1).getTime());
    expect(localDayStart('2024-02-29')).toBe(new Date(2024, 1, 29).getTime());
    expect(localDayStart('2026-02-31')).toBeNull();
    expect(localDayStart('2026-02-29')).toBeNull();
    expect(localDayStart('2026-13-01')).toBeNull();
  });
});
