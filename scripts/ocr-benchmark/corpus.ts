/**
 * 60 invented pages. Place names and lots are made up. Nothing here is a customer record.
 * Handwriting pages use Patrick Hand and say so. That is a typeface, not a pen scan.
 */

import type { BenchmarkCategory, BenchmarkLanguage, BenchmarkTable, PageTruth } from '@vision/core';

export const FONT_LIMIT = 'The glyphs are Patrick Hand, a typeface. They are not pen strokes.';

export interface CorpusPage extends PageTruth {
  skewDegrees: number;
  noiseAmplitude: number;
  jpegQuality: number;
  /** CSS blur in pixels before the noise. Poor scans use it. Others are 0. */
  blur: number;
  fontLimit: string | null;
}

const CATEGORIES: BenchmarkCategory[] = [
  ...Array<BenchmarkCategory>(10).fill('clean'),
  ...Array<BenchmarkCategory>(10).fill('poor'),
  ...Array<BenchmarkCategory>(8).fill('columns'),
  ...Array<BenchmarkCategory>(6).fill('table-simple'),
  ...Array<BenchmarkCategory>(5).fill('table-merged'),
  ...Array<BenchmarkCategory>(5).fill('table-borderless'),
  ...Array<BenchmarkCategory>(8).fill('stamp'),
  ...Array<BenchmarkCategory>(8).fill('handwriting'),
];

function languages(): BenchmarkLanguage[] {
  const bag: BenchmarkLanguage[] = [
    ...Array<BenchmarkLanguage>(20).fill('pt-BR'),
    ...Array<BenchmarkLanguage>(12).fill('en'),
    ...Array<BenchmarkLanguage>(9).fill('fr'),
    ...Array<BenchmarkLanguage>(9).fill('es'),
    ...Array<BenchmarkLanguage>(9).fill('de'),
    'zh',
  ];
  const placed: BenchmarkLanguage[] = Array.from({ length: bag.length });
  bag.forEach((language, index) => {
    placed[(index * 17) % bag.length] = language;
  });
  const zhAt = placed.indexOf('zh');
  const clean = placed[5];
  if (zhAt !== 5 && clean) {
    placed[zhAt] = clean;
    placed[5] = 'zh';
  }
  return placed;
}

const PLACES: Record<BenchmarkLanguage, readonly string[]> = {
  'pt-BR': [
    'Ribeira Nova',
    'Porto Cinzento',
    'Serra Baixa',
    'Campo Leste',
    'Ilha Seca',
    'Morro Claro',
    'Baía Funda',
    'Vale Nulo',
  ],
  en: [
    'Greyhaven',
    'Northwharf',
    'Millbend',
    'Stoneferry',
    'Reddock',
    'Lowmarsh',
    'Eastkiln',
    'Brambleyard',
  ],
  fr: [
    'Port-Gris',
    'Val-Neuf',
    'Roche-Basse',
    'Isle-Seiche',
    'Mont-Clair',
    'Baie-Creuse',
    'Champ-Levant',
    'Quai-Nord',
  ],
  es: [
    'Riba Nueva',
    'Puerto Gris',
    'Sierra Baja',
    'Campo Este',
    'Isla Seca',
    'Cerro Claro',
    'Bahia Honda',
    'Valle Nulo',
  ],
  de: [
    'Grauheim',
    'Nordkai',
    'Muehlbogen',
    'Steinfaehr',
    'Rotdock',
    'Tiefmarsch',
    'Ostofen',
    'Brombeerhof',
  ],
  zh: ['里贝拉'],
};

const MONTHS: Record<Exclude<BenchmarkLanguage, 'zh'>, readonly string[]> = {
  'pt-BR': [
    'janeiro',
    'fevereiro',
    'março',
    'abril',
    'maio',
    'junho',
    'julho',
    'agosto',
    'setembro',
    'outubro',
    'novembro',
    'dezembro',
  ],
  en: [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
  fr: [
    'janvier',
    'février',
    'mars',
    'avril',
    'mai',
    'juin',
    'juillet',
    'août',
    'septembre',
    'octobre',
    'novembre',
    'décembre',
  ],
  es: [
    'enero',
    'febrero',
    'marzo',
    'abril',
    'mayo',
    'junio',
    'julio',
    'agosto',
    'septiembre',
    'octubre',
    'noviembre',
    'diciembre',
  ],
  de: [
    'Januar',
    'Februar',
    'März',
    'April',
    'Mai',
    'Juni',
    'Juli',
    'August',
    'September',
    'Oktober',
    'November',
    'Dezember',
  ],
};

function place(language: BenchmarkLanguage, index: number): string {
  const list = PLACES[language];
  return list[index % list.length] ?? list[0] ?? 'Norte';
}

function dateLine(language: BenchmarkLanguage, index: number): string {
  if (language === 'zh') return '三月十二日';
  const day = 2 + (index % 27);
  const year = 2021 + (index % 4);
  const month = MONTHS[language][index % 12] ?? MONTHS[language][0];
  if (language === 'en') return `${month} ${day}, ${year}`;
  if (language === 'de') return `${day}. ${month} ${year}`;
  if (language === 'pt-BR') return `${day} de ${month} de ${year}`;
  return `${day} ${month} ${year}`;
}

function prose(language: BenchmarkLanguage, lot: number, where: string, when: string): string {
  if (language === 'zh') {
    return `北港记录第${lot}批货。地点是里贝拉。日期是三月十二日。未经核对不得出库。`;
  }
  if (language === 'pt-BR') {
    return `A Nota Norte registra o lote ${lot} do armazém de ${where}. O prazo combinado é ${when}. Nenhuma carga sai sem o selo de conferência.`;
  }
  if (language === 'en') {
    return `Northwind files lot ${lot} at the ${where} store. The agreed date is ${when}. Nothing leaves without the check stamp.`;
  }
  if (language === 'fr') {
    return `La note du Nord enregistre le lot ${lot} au dépôt de ${where}. La date convenue est le ${when}. Aucune charge ne part sans le sceau de contrôle.`;
  }
  if (language === 'es') {
    return `La nota del norte registra el lote ${lot} del almacén de ${where}. La fecha acordada es el ${when}. Ninguna carga sale sin el sello de revisión.`;
  }
  return `Die Nordnotiz erfasst Los ${lot} im Lager von ${where}. Das vereinbarte Datum ist der ${when}. Keine Ladung verlässt das Lager ohne den Prüfstempel.`;
}

function note(language: BenchmarkLanguage, lot: number, where: string): string {
  if (language === 'pt-BR') return `Lote ${lot}, ${where}. Conferir amanhã.`;
  if (language === 'en') return `Lot ${lot}, ${where}. Check tomorrow.`;
  if (language === 'fr') return `Lot ${lot}, ${where}. Vérifier demain.`;
  if (language === 'es') return `Lote ${lot}, ${where}. Revisar mañana.`;
  return `Los ${lot}, ${where}. Morgen prüfen.`;
}

function headings(language: BenchmarkLanguage): [string, string] {
  if (language === 'pt-BR') return ['Entrada', 'Saída'];
  if (language === 'en') return ['Intake', 'Dispatch'];
  if (language === 'fr') return ['Entrée', 'Sortie'];
  if (language === 'es') return ['Entrada', 'Salida'];
  return ['Eingang', 'Ausgang'];
}

function headers(language: BenchmarkLanguage): [string, string, string] {
  if (language === 'pt-BR') return ['Lote', 'Praça', 'Data'];
  if (language === 'en') return ['Lot', 'Place', 'Date'];
  if (language === 'fr') return ['Lot', 'Lieu', 'Date'];
  if (language === 'es') return ['Lote', 'Lugar', 'Fecha'];
  return ['Los', 'Ort', 'Datum'];
}

function caption(language: BenchmarkLanguage, lot: number): string {
  if (language === 'pt-BR') return `Quadro do lote ${lot}.`;
  if (language === 'en') return `Sheet for lot ${lot}.`;
  if (language === 'fr') return `Tableau du lot ${lot}.`;
  if (language === 'es') return `Cuadro del lote ${lot}.`;
  return `Blatt für Los ${lot}.`;
}

function mergedTitle(language: BenchmarkLanguage): string {
  if (language === 'pt-BR') return 'Lote e praça';
  if (language === 'en') return 'Lot and place';
  if (language === 'fr') return 'Lot et lieu';
  if (language === 'es') return 'Lote y lugar';
  return 'Los und Ort';
}

function simpleTable(
  language: BenchmarkLanguage,
  lot: number,
  where: string,
  when: string,
): BenchmarkTable {
  const [lotName, placeName, dateName] = headers(language);
  const other = place(language, lot + 3);
  return {
    rows: [
      [lotName, placeName, dateName],
      [String(lot), where, when],
      [String(lot + 11), other, when],
    ],
    merges: [],
  };
}

function mergedTable(
  language: BenchmarkLanguage,
  lot: number,
  where: string,
  when: string,
): BenchmarkTable {
  const [lotName, placeName, dateName] = headers(language);
  return {
    rows: [[mergedTitle(language)], [lotName, placeName, dateName], [String(lot), where, when]],
    merges: [{ row: 0, col: 0, rowspan: 1, colspan: 3 }],
  };
}

function tableText(title: string, table: BenchmarkTable): string {
  return [title, ...table.rows.flat()].join('\n');
}

function stampOf(language: BenchmarkLanguage, lot: number): string {
  if (language === 'pt-BR') return `VISTO ${lot}`;
  if (language === 'en') return `SEEN ${lot}`;
  if (language === 'fr') return `VU ${lot}`;
  if (language === 'es') return `VISTO ${lot}`;
  return `GESEHEN ${lot}`;
}

function build(
  index: number,
  category: BenchmarkCategory,
  language: BenchmarkLanguage,
): CorpusPage {
  const lot = 1800 + index;
  const where = place(language, index);
  const when = dateLine(language, index);
  const id = `p${String(index).padStart(2, '0')}`;
  let text = prose(language, lot, where, when);
  let table: BenchmarkTable | null = null;
  let stamp: string | null = null;
  if (category === 'columns') {
    const [left, right] = headings(language);
    text = `${left}\n${prose(language, lot, where, when)}\n${right}\n${prose(language, lot + 40, place(language, index + 1), when)}`;
  } else if (category === 'table-simple' || category === 'table-borderless') {
    table = simpleTable(language, lot, where, when);
    text = tableText(caption(language, lot), table);
  } else if (category === 'table-merged') {
    table = mergedTable(language, lot, where, when);
    text = tableText(caption(language, lot), table);
  } else if (category === 'stamp') {
    stamp = stampOf(language, lot);
    text = `${prose(language, lot, where, when)}\n${stamp}`;
  } else if (category === 'handwriting') {
    text = note(language, lot, where);
  }
  const poor = category === 'poor';
  return {
    id,
    category,
    language,
    text,
    table,
    stamp,
    skewDegrees: 2 + (index % 7) * 0.5,
    noiseAmplitude: poor ? 26 : 7,
    jpegQuality: poor ? 34 : 68,
    blur: poor ? 0.8 : 0,
    fontLimit: category === 'handwriting' ? FONT_LIMIT : null,
  };
}

export const pages: readonly CorpusPage[] = languages().map((language, index) => {
  const category = CATEGORIES[index];
  if (!category) throw new Error(`missing category ${index}`);
  return build(index, category, language);
});

export const TESS_LANGUAGE: Record<BenchmarkLanguage, string> = {
  'pt-BR': 'por',
  en: 'eng',
  fr: 'fra',
  es: 'spa',
  de: 'deu',
  zh: 'chi_sim',
};
