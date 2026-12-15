/** Small synthetic PDFs with real xref tables; optional oversized page tests partial failure. */
export function syntheticPdf(count: number, badPage = 0) {
  const objects: Buffer[] = [];
  const bytes = (text: string) => Buffer.from(text, 'ascii');
  objects.push(bytes('<< /Type /Catalog /Pages 2 0 R >>'));
  objects.push(
    bytes(
      `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${count} >>`,
    ),
  );
  objects.push(bytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));
  for (let i = 1; i <= count; i++) {
    const pageId = 4 + (i - 1) * 2;
    objects.push(
      bytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${i === badPage ? '20000 20000' : '612 792'}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`,
      ),
    );
    const stream = `BT /F1 14 Tf 40 760 Td (Synthetic invoice page ${i}) Tj ET`;
    objects.push(bytes(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));
  }
  let position = 9;
  const chunks = [bytes('%PDF-1.4\n')];
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(position);
    const chunk = Buffer.concat([bytes(`${index + 1} 0 obj\n`), object, bytes('\nendobj\n')]);
    chunks.push(chunk);
    position += chunk.length;
  });
  chunks.push(
    bytes(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
        .slice(1)
        .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
        .join(
          '',
        )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(chunks);
}
