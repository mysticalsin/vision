import { z } from 'zod';

// Object schemas probe `new Function` unless this is set first. The CSP reports that caught
// probe as script-src eval, so every module that builds a schema imports this before zod.
z.config({ jitless: true });
