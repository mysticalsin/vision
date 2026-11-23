import type { ServerType } from './permissions.js';

export interface ConnectionAttribution {
  connectionName: string;
  sourceLabel: string;
  title: string | null;
  sourceDate: string | null;
  sourceUrl: string | null;
  retrievedThrough: string;
  retrievedAt: number;
  missing: Array<'title' | 'sourceDate' | 'sourceUrl'>;
}

const SOURCE_LABELS: Readonly<Record<ServerType, string>> = {
  outline: 'Outline',
  http: 'HTTP',
  other: 'Other',
};

/** Citation shape for a test. The MVP lists tools, so title, date, and URL stay null unless passed. */
export function connectionAttribution(input: {
  connectionName: string;
  serverType: string;
  retrievedAt: number;
  title: string | null;
  sourceDate: string | null;
  sourceUrl: string | null;
}): ConnectionAttribution {
  const sourceLabel =
    input.serverType in SOURCE_LABELS
      ? SOURCE_LABELS[input.serverType as ServerType]
      : 'not returned';
  const missing: ConnectionAttribution['missing'] = [];
  if (input.title === null) missing.push('title');
  if (input.sourceDate === null) missing.push('sourceDate');
  if (input.sourceUrl === null) missing.push('sourceUrl');
  return {
    connectionName: input.connectionName,
    sourceLabel,
    title: input.title,
    sourceDate: input.sourceDate,
    sourceUrl: input.sourceUrl,
    retrievedThrough: input.connectionName,
    retrievedAt: input.retrievedAt,
    missing,
  };
}
