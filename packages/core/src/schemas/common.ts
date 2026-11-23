import '../zod-jitless.js';
import { z } from 'zod';
import { normalizeEmail } from '../ids.js';

/** Trimmed, lowercased, valid email. */
export const EmailSchema = z.string().transform(normalizeEmail).pipe(z.email().max(254));

/** ULID string id. */
export const IdSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Invalid id');
