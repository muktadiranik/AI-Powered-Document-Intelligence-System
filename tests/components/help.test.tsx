import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '../../apps/web/src/app.js';
import { GuideContent } from '../../apps/web/src/pages/help.js';

vi.mock('../../apps/web/src/session.js', () => ({
  useConnection: () => ({
    session: null,
    restoring: true,
    disconnect: vi.fn(),
    restore: vi.fn(),
    disconnecting: false,
  }),
}));
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
let cache: QueryClient;
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('API unavailable')));
});
afterEach(() => {
  cache?.clear();
  if (originalScroll)
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  vi.unstubAllGlobals();
});
function openHelp() {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={['/help']}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Help user guide', () => {
  it('is readable during session restoration without an authenticated account or API', async () => {
    openHelp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
    expect(screen.getByRole('article', { name: 'Application user guide' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Approve or reject an invoice' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Compare a PDF invoice with Excel' })).toBeVisible();
    expect(screen.getAllByRole('table').length).toBeGreaterThan(0);
    expect(screen.queryByText('Restoring your session…')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute('aria-current', 'page');
    await waitFor(() => expect(screen.queryByText('Checking API…')).not.toBeInTheDocument());
    expect(screen.getByRole('article', { name: 'Application user guide' })).toBeVisible();
  });
  it('moves keyboard focus to the selected contents heading', async () => {
    openHelp();
    await screen.findByRole('heading', { name: 'Help', level: 1 });
    await userEvent.click(screen.getByRole('link', { name: 'Approve or reject an invoice' }));
    const heading = screen.getByRole('heading', { name: 'Approve or reject an invoice' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute('id', 'guide-approve-or-reject-an-invoice');
    expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  });
  it('renders repository links safely and excludes raw HTML, unsafe URLs and remote images', () => {
    const { container } = render(
      <MemoryRouter>
        <GuideContent
          source={
            '# constructor\n\n[Setup](../README.md#start-locally)\n\n[unsafe](javascript:alert(1))\n\n[broken](https://[)\n\n<script>alert(1)</script>\n\n![remote](https://example.invalid/track.png)'
          }
        />
      </MemoryRouter>,
    );
    const setup = screen.getByRole('link', { name: /Setup/ });
    expect(setup).toHaveAttribute(
      'href',
      'https://github.com/muktadiranik/AI-Powered-Document-Intelligence-System/blob/main/README.md#start-locally',
    );
    expect(setup).toHaveAttribute('target', '_blank');
    expect(setup).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('unsafe').closest('a')).toBeNull();
    expect(screen.getByText('broken').closest('a')).toBeNull();
    expect(container.querySelector('script, img')).toBeNull();
    expect(screen.getByRole('heading', { name: 'constructor' })).toHaveAttribute(
      'id',
      'guide-constructor',
    );
  });
});
