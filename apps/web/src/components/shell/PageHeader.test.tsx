import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PageHeader } from './PageHeader';

function Settings({ tab }: { tab: 'nested' | 'plain' | 'gone' }) {
  if (tab === 'gone') return <h1>Library</h1>;
  return (
    <>
      <PageHeader title="Settings" />
      {tab === 'nested' ? (
        <section>
          <PageHeader title="Privacy and security" level={2} />
        </section>
      ) : null}
    </>
  );
}

describe('PageHeader document title', () => {
  it('drops back to the page title when a nested header goes away', () => {
    document.title = 'Vision';
    const view = render(<Settings tab="nested" />);
    expect(document.title).toBe('Privacy and security · Vision');

    view.rerender(<Settings tab="plain" />);
    expect(document.title).toBe('Settings · Vision');

    view.unmount();
    expect(document.title).toBe('Vision');
  });

  it('does not leave the outer title on the next page', () => {
    document.title = 'Vision';
    const view = render(<Settings tab="nested" />);
    expect(document.title).toBe('Privacy and security · Vision');

    view.rerender(<Settings tab="gone" />);
    expect(document.title).toBe('Vision');
    view.unmount();
  });
});
