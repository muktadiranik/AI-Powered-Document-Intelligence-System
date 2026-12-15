import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useSession } from '../session.js';
import { Empty, Loading } from '../ui.js';

export function PdfPreview({ documentId, pageNumber }: { documentId: string; pageNumber: number }) {
  const { client } = useSession();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    let stopped = false;
    let loading: PDFDocumentLoadingTask | undefined;
    let rendering: RenderTask | undefined;
    const element = canvas.current;
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        if (stopped) return;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        loading = pdfjs.getDocument({
          ...client.originalSource(documentId),
          disableStream: true,
          disableAutoFetch: true,
          rangeChunkSize: 65536,
          enableXfa: false,
          disableFontFace: true,
          useWasm: false,
          disableWorkerRendering: true,
          canvasMaxAreaInBytes: 16000000,
        });
        const pdf = await loading.promise;
        if (stopped) return;
        const page = await pdf.getPage(pageNumber);
        if (stopped || !element) return;
        const original = page.getViewport({ scale: 1 });
        const scale = Math.min(
          1.5,
          1500 / original.width,
          Math.sqrt(4000000 / (original.width * original.height)),
        );
        const viewport = page.getViewport({ scale });
        element.width = Math.ceil(viewport.width);
        element.height = Math.ceil(viewport.height);
        rendering = page.render({ canvas: element, viewport });
        await rendering.promise;
        page.cleanup();
        if (!stopped) setState('ready');
      } catch {
        if (!stopped) setState('unavailable');
      }
    })();
    return () => {
      stopped = true;
      rendering?.cancel();
      void loading?.destroy().catch(() => undefined);
      if (element) {
        element.width = 0;
        element.height = 0;
      }
    };
  }, [client, documentId, pageNumber]);
  return (
    <div className="pdf-preview">
      {state === 'loading' && <Loading label={`Rendering original page ${pageNumber}…`} />}
      {state === 'unavailable' && (
        <Empty title="Original page preview unavailable">
          The PDF may require a password, be damaged, or use unsupported fonts or features.
          Extracted observations remain available below; inspect the original when needed.
        </Empty>
      )}
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Original PDF page ${pageNumber}`}
        hidden={state !== 'ready'}
      />
      <p className="footnote">
        Original PDF page {pageNumber} · bounded canvas rendering. Interactive forms, embedded
        scripts and links are not executed. Text and source coordinates follow below.
      </p>
    </div>
  );
}
