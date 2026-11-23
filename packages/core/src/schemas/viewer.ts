import '../zod-jitless.js';
import { z } from 'zod';
import { EmailSchema } from './common.js';

/** A viewer asks for an email OTP to open a Screening shared with them. */
export const ViewerRequestOtpBody = z.object({ email: EmailSchema });
export type ViewerRequestOtpBody = z.infer<typeof ViewerRequestOtpBody>;

export const ViewerVerifyOtpBody = z.object({
  email: EmailSchema,
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
});
export type ViewerVerifyOtpBody = z.infer<typeof ViewerVerifyOtpBody>;
