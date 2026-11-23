import '../zod-jitless.js';
import { z } from 'zod';
import { EmailSchema } from './common.js';

export const RequestOtpBody = z.object({ email: EmailSchema });
export type RequestOtpBody = z.infer<typeof RequestOtpBody>;

export const VerifyOtpBody = z.object({
  email: EmailSchema,
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
});
export type VerifyOtpBody = z.infer<typeof VerifyOtpBody>;
