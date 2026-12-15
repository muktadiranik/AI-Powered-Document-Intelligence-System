import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { Badge, ErrorBox, Pager, SourceLink } from '../../apps/web/src/ui.js';
import { SourceContent } from '../../apps/web/src/pages/preview.js';
import { intermediateSchema } from '@docintel/contracts';
import { ApiError } from '../../apps/web/src/client.js';

describe('review controls', () => {
  it('keeps processing and review states distinct and supports keyboard pagination', async () => {
    const next = vi.fn();
    render(
      <>
        <Badge value="partially_succeeded" />
        <Badge value="needs_review" />
        <Pager pageNumber={1} nextCursor="next" previous={vi.fn()} next={next} />
      </>,
    );
    expect(screen.getByText('partially succeeded')).toBeVisible();
    expect(screen.getByText('needs review')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    expect(next).toHaveBeenCalledOnce();
  });
  it('preserves scoped provenance and escapes hostile labels', () => {
    render(
      <MemoryRouter>
        <SourceLink
          documentId="doc"
          artifactId="artifact"
          locator={{ row: 57, column: 14 }}
          quote="<script>bad</script>"
          label="<img src=x onerror=bad>"
        />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', expect.stringContaining('row=57&column=14'));
    expect(link).toHaveTextContent('<img src=x onerror=bad>');
    expect(document.querySelector('img')).toBeNull();
  });
  it('explains permission errors and retains the diagnostic request reference', () => {
    render(
      <ErrorBox error={new ApiError(403, 'ROLE_REQUIRED', 'Reviewer required', 'request-123')} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Your account does not have permission');
    expect(screen.getByRole('alert')).toHaveTextContent('request-123');
  });
  it('renders no invented text for an unreadable source', () => {
    const ir = intermediateSchema.parse({
      schemaVersion: '1.0',
      kind: 'image',
      metadata: {},
      regions: [],
      documentId: crypto.randomUUID(),
      unitId: crypto.randomUUID(),
      sourceName: 'unreadable.png',
      text: '',
      textBlocks: [],
      tables: [],
      warnings: [],
      engines: [],
      transforms: [],
      quality: {},
    });
    render(<SourceContent ir={ir} />);
    expect(screen.getByText('No readable text in this unit')).toBeVisible();
    expect(screen.getByText(/No text has been invented/)).toBeVisible();
  });
});
