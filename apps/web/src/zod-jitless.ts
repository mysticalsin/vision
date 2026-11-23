import { z } from 'zod';

// Zod probes `new Function` the first time an object schema is created. The CSP reports that
// caught probe as script-src eval. This module is the first import in main.tsx, so the probe
// is off before the shell loads the core barrel and its schemas are built.
z.config({ jitless: true });
