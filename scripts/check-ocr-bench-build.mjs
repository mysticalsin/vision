/**
 * A production build does not compile the recognition check.
 * The e2e server sets VITE_OCR_BENCH and E2E_PORT together.
 */
if (process.env.VITE_OCR_BENCH === '1' && process.env.E2E_PORT === undefined) {
  console.error('The recognition check is not part of a production build.');
  process.exit(1);
}
