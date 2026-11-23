import type { ScopeSignals } from './scope.js';

/** Reads the three directory signals for one person. Entra and Power BI adapters come later. */
export interface ScopeSignalProvider {
  signalsFor(user: { id: string; email: string }): Promise<ScopeSignals>;
}

/**
 * Test double. Pass a fixed reading, or a function when the reading depends on the person.
 * There is no network adapter in this slice.
 */
export class FakeScopeSignals implements ScopeSignalProvider {
  constructor(
    private readonly read:
      | ScopeSignals
      | ((user: { id: string; email: string }) => ScopeSignals | Promise<ScopeSignals>),
  ) {}

  signalsFor(user: { id: string; email: string }): Promise<ScopeSignals> {
    const read = this.read;
    return Promise.resolve(typeof read === 'function' ? read(user) : read);
  }
}
