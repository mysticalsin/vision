/**
 * A production build does not compile the recognition check.
 * The e2e server sets VITE_OCR_BENCH and E2E_PORT together.
 */
const e2ePort = process.env.E2E_PORT ?? '';
if (process.env.VITE_OCR_BENCH === '1' && e2ePort === '') {
  console.error('The recognition check is not part of a production build.');
  process.exit(1);
}
