import { describe, expect, it } from 'vitest';
import { detectCustomers, findCustomerMention } from './detect.js';
import type { Detection } from './detect.js';
import { normalizeOrg } from './normalize.js';
import { jaroWinkler } from './match.js';

type Input = Parameters<typeof detectCustomers>[0];

function run(partial: Partial<Input>): Detection[] {
  return detectCustomers({
    transcript: [],
    screen: [],
    llmOrgs: [],
    customers: [],
    ignored: [],
    ...partial,
  });
}

const socgen = { id: 'c-sg', name: 'Société Générale', aliases: ['SocGen'] };

describe('normalizeOrg', () => {
  it('strips accents, case and punctuation', () => {
    expect(normalizeOrg("L'Oréal")).toBe('l oreal');
    expect(normalizeOrg('  Société--Générale!! ')).toBe('societe generale');
  });
  it('drops trailing legal suffixes repeatedly but never the only token', () => {
    expect(normalizeOrg('Société Générale SA')).toBe('societe generale');
    expect(normalizeOrg('Acme Group Ltd.')).toBe('acme');
    expect(normalizeOrg('Groupe SA')).toBe('groupe');
    expect(normalizeOrg('Inc')).toBe('inc');
    expect(normalizeOrg('')).toBe('');
  });
});

describe('jaroWinkler', () => {
  it('matches the reference values', () => {
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.9611, 3);
    expect(jaroWinkler('dixon', 'dicksonx')).toBeCloseTo(0.8133, 3);
    expect(jaroWinkler('crate', 'trace')).toBeCloseTo(0.7333, 3);
    // Five shared leading characters: the prefix bonus is capped at four.
    expect(jaroWinkler('bbecezbbx', 'bbececbbb')).toBeCloseTo(0.9111, 3);
    expect(jaroWinkler('dwayne', 'duane')).toBeCloseTo(0.84, 2);
    expect(jaroWinkler('abc', 'abc')).toBe(1);
    expect(jaroWinkler('abc', 'xyz')).toBe(0);
    expect(jaroWinkler('', 'a')).toBe(0);
  });
});

describe('detectCustomers', () => {
  it('returns [] for empty inputs', () => {
    expect(run({})).toEqual([]);
  });

  it('matches an alias in the transcript and the name on screen', () => {
    const out = run({
      customers: [socgen],
      transcript: [{ startMs: 5000, text: 'we worked with socgen last year' }],
      screen: [{ ms: 9000, text: 'SOCIÉTÉ GÉNÉRALE SA', frameKey: 'f/9' }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      matchedCustomerId: 'c-sg',
      source: 'speech',
      ms: 5000,
      frameKey: 'f/9',
      confidence: 1,
    });
  });

  it('matches accents, case and punctuation', () => {
    const out = run({
      customers: [{ id: 'lo', name: "L'Oréal", aliases: [] }],
      transcript: [{ startMs: 0, text: 'the loreal account' }],
    });
    expect(out.map((d) => d.matchedCustomerId)).toEqual(['lo']);
    const out2 = run({
      customers: [{ id: 'lo', name: 'loreal', aliases: [] }],
      screen: [{ ms: 1, text: "L'Oréal Paris", frameKey: 'k' }],
    });
    expect(out2.map((d) => d.matchedCustomerId)).toEqual(['lo']);
  });

  it('fuzzy matches multi-token names', () => {
    const out = run({
      customers: [{ id: 'sg', name: 'Société Générale SA', aliases: [] }],
      transcript: [{ startMs: 100, text: 'Societe Generale is a bank' }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.matchedCustomerId).toBe('sg');
    const typo = run({
      customers: [{ id: 'sg', name: 'Societe Generale', aliases: [] }],
      transcript: [{ startMs: 100, text: 'Societe Generalle is a bank' }],
    });
    expect(typo).toHaveLength(1);
    expect(typo[0]?.confidence).toBeGreaterThanOrEqual(0.92);
    expect(typo[0]?.confidence).toBeLessThan(1);
  });

  it('requires exact token equality for short names and aliases', () => {
    const c = [{ id: 'bnp', name: 'BNP Paribas', aliases: ['BNP'] }];
    expect(run({ customers: c, transcript: [{ startMs: 0, text: 'bnpx rocks' }] })).toEqual([]);
    expect(
      run({ customers: c, transcript: [{ startMs: 0, text: 'we met BNP today' }] }),
    ).toHaveLength(1);
    expect(run({ customers: c, transcript: [{ startMs: 0, text: 'bn px' }] })).toEqual([]);
  });

  it('ignores unrelated text', () => {
    expect(
      run({ customers: [socgen], transcript: [{ startMs: 0, text: 'nothing to see here' }] }),
    ).toEqual([]);
  });

  it('keeps a lowercase common word at low confidence but still reports it (fail closed)', () => {
    const c = [{ id: 'tot', name: 'Total', aliases: [] }];
    const cost = run({ customers: c, screen: [{ ms: 1, text: 'total cost', frameKey: 'f' }] });
    expect(cost).toHaveLength(1);
    expect(cost[0]?.matchedCustomerId).toBe('tot');
    expect(cost[0]?.confidence).toBeLessThan(0.6);
    const upper = run({ customers: c, screen: [{ ms: 1, text: 'TOTAL', frameKey: 'f' }] });
    expect(upper[0]?.confidence).toBe(1);
    const cap = run({ customers: c, transcript: [{ startMs: 1, text: 'Total were there' }] });
    expect(cap[0]?.confidence).toBe(1);
  });

  it('turns likely-customer LLM orgs into unmatched detections', () => {
    const out = run({
      llmOrgs: [{ name: 'ACME Logistics', source: 'speech', ms: 4000, isLikelyCustomer: true }],
    });
    expect(out).toEqual([
      {
        text: 'ACME Logistics',
        normalized: 'acme logistics',
        matchedCustomerId: null,
        source: 'llm',
        ms: 4000,
        frameKey: null,
        confidence: 0.7,
      },
    ]);
  });

  it('ignores non-customer LLM orgs', () => {
    expect(
      run({ llmOrgs: [{ name: 'Mozilla', source: 'screen', ms: 1, isLikelyCustomer: false }] }),
    ).toEqual([]);
  });

  it('lets the ignored list win over the LLM', () => {
    const out = run({
      llmOrgs: [{ name: 'Microsoft Azure', source: 'screen', ms: 1, isLikelyCustomer: true }],
      ignored: ['microsoft azure'],
    });
    expect(out).toEqual([]);
    const out2 = run({
      llmOrgs: [{ name: 'Microsoft Azure Inc.', source: 'screen', ms: 1, isLikelyCustomer: true }],
      ignored: ['Microsoft Azure'],
    });
    expect(out2).toEqual([]);
  });

  it('flags a known customer even when the LLM says it is not a customer', () => {
    const out = run({
      customers: [{ id: 'c1', name: 'Globex', aliases: [] }],
      llmOrgs: [{ name: 'Globex Corporation', source: 'speech', ms: 700, isLikelyCustomer: false }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ matchedCustomerId: 'c1', source: 'llm', ms: 700 });
  });

  it('uses calibrated customerConfidence when present on LLM orgs', () => {
    const out = run({
      customers: [{ id: 'c1', name: 'Globex', aliases: [] }],
      llmOrgs: [
        {
          name: 'ACME Logistics',
          source: 'speech',
          ms: 1000,
          isLikelyCustomer: false,
          customerConfidence: 0.88,
        },
        {
          name: 'Snowflake',
          source: 'screen',
          ms: 2000,
          isLikelyCustomer: true,
          customerConfidence: 0.12,
        },
        // Known customer still reported at >= 0.7 even if decision model scored low.
        {
          name: 'Globex',
          source: 'speech',
          ms: 3000,
          isLikelyCustomer: false,
          customerConfidence: 0.05,
        },
      ],
    });
    expect(out).toEqual([
      {
        text: 'ACME Logistics',
        normalized: 'acme logistics',
        matchedCustomerId: null,
        source: 'llm',
        ms: 1000,
        frameKey: null,
        confidence: 0.88,
      },
      {
        text: 'Globex',
        normalized: 'globex',
        matchedCustomerId: 'c1',
        source: 'llm',
        ms: 3000,
        frameKey: null,
        confidence: 0.7,
      },
    ]);
  });

  it('matches LLM likely-customer orgs to a known customer', () => {
    const out = run({
      customers: [socgen],
      llmOrgs: [{ name: 'Societe Generale', source: 'speech', ms: 10, isLikelyCustomer: true }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.matchedCustomerId).toBe('c-sg');
  });

  it('dedupes by customer keeping earliest ms, max confidence and a frameKey', () => {
    const out = run({
      customers: [socgen],
      transcript: [
        { startMs: 3000, text: 'socgen again' },
        { startMs: 1000, text: 'the socgen team' },
      ],
      screen: [{ ms: 2000, text: 'Societe Generale', frameKey: 'f/2' }],
      llmOrgs: [{ name: 'Societe Generale', source: 'speech', ms: 500, isLikelyCustomer: true }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ms: 500, source: 'llm', confidence: 1, frameKey: 'f/2' });
  });

  it('dedupes unmatched LLM orgs by normalized text', () => {
    const out = run({
      llmOrgs: [
        { name: 'Acme Ltd', source: 'screen', ms: 90, isLikelyCustomer: true },
        { name: 'ACME', source: 'speech', ms: 30, isLikelyCustomer: true },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.ms).toBe(30);
  });

  it('keeps different customers separate and sorts by ms', () => {
    const out = run({
      customers: [socgen, { id: 'g', name: 'Globex', aliases: [] }],
      transcript: [
        { startMs: 9000, text: 'socgen' },
        { startMs: 100, text: 'Globex' },
      ],
    });
    expect(out.map((d) => d.matchedCustomerId)).toEqual(['g', 'c-sg']);
  });

  it('reports 191 customer hits, including customer 7, for 10k words', () => {
    const vocab = Array.from({ length: 3000 }, (_, i) => `w${(i * 7919).toString(36)}x${i}`);
    const words: string[] = [];
    for (let i = 0; i < 10_000; i++) words.push(vocab[(i * 31 + (i % 7)) % vocab.length] ?? 'a');
    const customers = Array.from({ length: 200 }, (_, i) => ({
      id: `c${i}`,
      name: `Customer${i.toString(36)} Holdings Partners`,
      aliases: [`Cust${i.toString(36)}`],
    }));
    words[5000] = 'customer7 holdings partners';
    const out = run({ customers, transcript: [{ startMs: 0, text: words.join(' ') }] });
    const ids = out.map((d) => d.matchedCustomerId);
    expect(ids).toContain('c7');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(191);
  });

  it('pre-filters never drop a pair that plain Jaro-Winkler >= 0.92 would match', () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed % n;
    };
    const word = () => Array.from({ length: 4 + rnd(6) }, () => 'abcde'[rnd(5)]).join('');
    const mutate = (w: string) => {
      const chars = w.split('');
      for (let i = rnd(3); i > 0; i--) chars[rnd(chars.length)] = 'abcdexyz'[rnd(8)] ?? 'a';
      return chars.join('');
    };
    for (let i = 0; i < 1200; i++) {
      const name = i % 4 < 2 ? word() : `${word()} ${word()}`;
      const text = i % 2 === 0 ? mutate(name) : i % 4 === 1 ? word() : `${word()} ${word()}`;
      const expected = name === text || jaroWinkler(text, name) >= 0.92;
      const got = run({
        customers: [{ id: 'x', name, aliases: [] }],
        transcript: [{ startMs: 0, text }],
      }).length;
      if (expected) expect(got, `${name} / ${text}`).toBeGreaterThan(0);
    }
  });

  describe('known customers beat the ignored list', () => {
    const azure = [{ id: 'az', name: 'Azure', aliases: [] }];
    it('text sources', () => {
      const t = run({
        customers: azure,
        transcript: [{ startMs: 5, text: 'Azure rocks' }],
        ignored: ['azure'],
      });
      expect(t.map((d) => d.matchedCustomerId)).toEqual(['az']);
      const sc = run({
        customers: azure,
        screen: [{ ms: 7, text: 'AZURE', frameKey: 'f' }],
        ignored: ['Azure'],
      });
      expect(sc.map((d) => d.matchedCustomerId)).toEqual(['az']);
    });
    it('LLM source: ignored only suppresses the unmatched fallback', () => {
      const llm = [{ name: 'Azure', source: 'speech' as const, ms: 9, isLikelyCustomer: true }];
      const matched = run({ customers: azure, llmOrgs: llm, ignored: ['azure'] });
      expect(matched.map((d) => d.matchedCustomerId)).toEqual(['az']);
      expect(run({ llmOrgs: llm, ignored: ['azure'] })).toEqual([]);
    });
  });

  describe('short names tolerate spacing and punctuation', () => {
    const hits = (name: string, text: string) =>
      run({
        customers: [{ id: 'x', name, aliases: [] }],
        transcript: [{ startMs: 0, text }],
      }).length;
    it.each([
      ['AT&T', 'ATT'],
      ['AT&T', 'we use AT&T'],
      ['AT&T', 'AT and T'],
      ['H&M', 'HM'],
      ['H&M', 'H and M'],
      ['H&M', 'H & M stores'],
      ['BNP', 'the B N P team'],
      ['BNP', 'B.N.P.'],
      ['Marks and Spencer', 'Marks & Spencer'],
    ])('%s matches "%s"', (name, text) => {
      expect(hits(name, text)).toBe(1);
    });
    it.each([
      ['BNP', 'bnpx'],
      ['AT&T', 'attic'],
      ['H&M', 'hmm'],
    ])('%s does not match "%s"', (name, text) => {
      expect(hits(name, text)).toBe(0);
    });
  });

  describe('scripts without spaces', () => {
    const hit = (name: string, text: string) =>
      run({
        customers: [{ id: 'x', name, aliases: [] }],
        transcript: [{ startMs: 0, text }],
      });
    it('finds names inside CJK runs', () => {
      expect(hit('トヨタ', 'トヨタ自動車のデモ')).toHaveLength(1);
      expect(hit('华为', '我们和华为合作')).toHaveLength(1);
      expect(hit('삼성전자', '삼성전자는 좋다')).toHaveLength(1);
      expect(hit('삼성 전자', '삼성전자는 좋다')).toHaveLength(1);
      expect(hit('ไทย', 'บริษัทไทยจำกัด')).toHaveLength(1);
    });
    it('reports containment below exact confidence and exact equality at 1', () => {
      expect(hit('华为', '我们和华为合作')[0]?.confidence).toBe(0.8);
      expect(hit('华为', '华为')[0]?.confidence).toBe(1);
    });
    it('does not merge distinct kana via combining marks', () => {
      expect(hit('ハンク', 'バンクのデモ')).toEqual([]);
      expect(hit('バンク', 'バンクのデモ')).toHaveLength(1);
      expect(hit('バンク', 'バンクのデモ'.normalize('NFD'))).toHaveLength(1);
    });
    it('does not match unrelated CJK text', () => {
      expect(hit('华为', '我们和苹果合作')).toEqual([]);
    });
  });

  describe('compact containment in larger tokens', () => {
    const hit = (name: string, text: string) =>
      run({
        customers: [{ id: 'x', name, aliases: [] }],
        transcript: [{ startMs: 0, text }],
      });
    it('matches AcmeBank against "Acme Bank" and "Acmebank"', () => {
      expect(hit('Acme Bank', 'AcmeBank portal')).toHaveLength(1);
      expect(hit('Acmebank', 'AcmeBank portal')).toHaveLength(1);
    });
    it('matches a 6-character alias inside a larger token at 0.8', () => {
      const out = run({
        customers: [{ id: 'sg', name: 'Société Générale', aliases: ['SocGen'] }],
        transcript: [{ startMs: 0, text: 'open SocGenPortal now' }],
      });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ matchedCustomerId: 'sg', confidence: 0.8 });
    });
    it('does not apply to names shorter than 5 characters', () => {
      expect(hit('Acme', 'Acmebank portal')).toEqual([]);
      expect(hit('BNP', 'BNPParibas')).toEqual([]);
    });
  });

  it('reports Société Générale and Michelin in a 12k-word transcript', () => {
    const common = (
      'the of and to in is you that it he was for on are as with his they at be this from i have or by one ' +
      'had not but what all were when we there can an your which their said if do will each about how up out ' +
      'them then she many some so these would other into has more her two like him see time could no make ' +
      'than first been its who now people my made over did down only way find use may water long little very ' +
      'after words called just where most know get through back much before go good new write our me man too ' +
      'any day same right look think also around another came come work three word must because does part ' +
      'even place well such here take why help put different away again off went old number great tell men ' +
      'say small every found still between name should home big give air line set own under read last never ' +
      'us left end along while might next sound below saw something thought both few those always show large ' +
      'often together asked house don world going want school important until form food keep children feet ' +
      'land side without boy once animal life enough took sometimes four head above kind began almost live ' +
      'page got earth need far hand high year mother light country father let night picture being study ' +
      'second soon story since white ever paper hard near sentence better best across during today however ' +
      'sure knew try told young sun thing whole hear example heard several change answer room sea against ' +
      'top turned learn point city play toward five using himself usually money seen didn car morning'
    ).split(' ');
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return Math.floor(seed / 65536) % n;
    };
    const real = [
      'Orange',
      'Total',
      'Carrefour',
      'Danone',
      'Michelin',
      'Renault',
      'Peugeot',
      'Airbus',
      'Thales',
      'Capgemini',
      'Sanofi',
      "L'Oréal",
      'Engie',
      'AXA',
      'BNP Paribas',
      'Société Générale',
      'Crédit Agricole',
      'Air France',
      'Deutsche Bank',
      'Banco Santander',
      'Royal Dutch Shell',
      'British Petroleum',
      'Vodafone Group',
      'Unilever',
      'Nestlé SA',
      'Siemens AG',
      'Allianz SE',
      'Telefónica',
      'Iberdrola',
      'Banque Populaire',
      'Caisse dEpargne',
      'La Poste',
      'Saint-Gobain',
      'Schneider Electric',
    ];
    const syl = [
      'val',
      'tor',
      'kor',
      'bex',
      'lum',
      'nor',
      'dic',
      'fre',
      'ight',
      'sol',
      'ara',
      'mon',
      'tek',
      'vi',
      'sta',
    ];
    const gen = (): string => {
      const w = (): string => {
        const a = (syl[rnd(syl.length)] ?? '') + (syl[rnd(syl.length)] ?? '');
        return a.charAt(0).toUpperCase() + a.slice(1);
      };
      return rnd(2) === 0 ? w() : `${w()} ${w()}`;
    };
    const names = [...real];
    while (names.length < 200) names.push(gen());
    const customers = names.map((name, i) => ({
      id: `c${i}`,
      name,
      aliases: i % 5 === 0 ? [name.split(' ')[0] ?? name] : [],
    }));
    const words: string[] = [];
    for (let i = 0; i < 12_000; i++) words.push(common[rnd(common.length)] ?? 'the');
    words[6000] = 'Societe Generale';
    words[9000] = 'Michelin';
    const text = words.join(' ');
    const out = run({ customers, transcript: [{ startMs: 1, text }] });
    expect(out.map((d) => d.matchedCustomerId)).toEqual(['c15', 'c4']);
  });

  describe('"and" next to a customer name', () => {
    const c = [
      { id: 'bnp', name: 'BNP Paribas', aliases: ['BNP'] },
      { id: 'or', name: 'Orange', aliases: [] },
      { id: 'ac', name: 'Acme', aliases: [] },
    ];
    it.each([
      ['we met Siemens and BNP today', 'bnp', 'BNP', 'bnp'],
      ['Orange and BNP Paribas', 'bnp', 'BNP', 'bnp'],
      ['Acme and Orange', 'or', 'Orange', 'orange'],
      ['Acme and Orange', 'ac', 'Acme', 'acme'],
      ['BNP and', 'bnp', 'BNP', 'bnp'],
    ])('%s -> %s', (text, id, span, normalized) => {
      const d = run({ customers: c, transcript: [{ startMs: 0, text }] }).find(
        (x) => x.matchedCustomerId === id,
      );
      expect(d).toMatchObject({ text: span, normalized });
    });
    it('still detects a customer literally named "And" on its own token', () => {
      const out = run({
        customers: [{ id: 'and', name: 'And', aliases: [] }],
        transcript: [{ startMs: 0, text: 'rock and roll' }],
      });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ matchedCustomerId: 'and', text: 'and', normalized: 'and' });
    });
  });
});

describe('findCustomerMention', () => {
  const globex = { id: 'c-gx', name: 'Globex', aliases: ['Globex Corp'] };

  it('finds the earliest mention in transcript or OCR and says which', () => {
    const m = findCustomerMention(globex, [
      { kind: 'transcript', startMs: 20_000, text: 'then we show the Globex dashboard' },
      { kind: 'ocr', startMs: 5000, text: 'GLOBEX CORP quarterly report' },
    ]);
    expect(m).toMatchObject({ source: 'screen', startMs: 5000, confidence: 1 });
  });

  it('ignores summary chunks and unrelated text, and returns null without a mention', () => {
    expect(
      findCustomerMention(globex, [
        { kind: 'summary', startMs: null, text: 'A walkthrough for Globex' },
        { kind: 'transcript', startMs: 0, text: 'nothing about any client here' },
      ]),
    ).toBeNull();
  });
});
