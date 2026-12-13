/**
 * Appends pages to an existing PDF as an incremental update (ISO 32000-1, 7.5.6): the original
 * bytes stay untouched and the new objects, a rewritten page tree node, a cross-reference section
 * and a trailer pointing back with /Prev follow them. The signed agreement is therefore a byte
 * prefix of the executed document, and anyone can check SHA-256(prefix) against the agreement
 * hash printed on the certificate page.
 *
 * Only what pdfkit emits is supported: classic xref table + trailer, uncompressed catalog and
 * page-tree dictionaries.
 */

export type LineFont = 'regular' | 'bold' | 'mono';

export interface PdfLine {
  text: string;
  font?: LineFont;
  size?: number;
  /** Extra space before the line, in points. */
  gapBefore?: number;
}

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 54;

export class PdfAppendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfAppendError';
  }
}

interface TrailerInfo {
  size: number;
  root: number;
  info?: number;
  id?: string;
  prevXref: number;
}

function parseTrailer(src: string): TrailerInfo {
  const startIdx = src.lastIndexOf('startxref');
  if (startIdx < 0) throw new PdfAppendError('PDF has no startxref');
  const prevMatch = /startxref\s+(\d+)/.exec(src.slice(startIdx));
  const trailerIdx = src.lastIndexOf('trailer', startIdx);
  if (!prevMatch || trailerIdx < 0) throw new PdfAppendError('PDF has no classic trailer');
  const dict = src.slice(trailerIdx, startIdx);
  const size = /\/Size\s+(\d+)/.exec(dict);
  const root = /\/Root\s+(\d+)\s+0\s+R/.exec(dict);
  if (!size || !root) throw new PdfAppendError('PDF trailer lacks /Size or /Root');
  const info = /\/Info\s+(\d+)\s+0\s+R/.exec(dict);
  const id = /\/ID\s*(\[[^\]]*\])/.exec(dict);
  return {
    size: Number(size[1]),
    root: Number(root[1]),
    info: info ? Number(info[1]) : undefined,
    id: id ? id[1] : undefined,
    prevXref: Number(prevMatch[1]),
  };
}

/** Body of the latest definition of object `num` (between "obj" and "endobj"). */
function objectBody(src: string, num: number): string {
  const re = new RegExp(`(?:^|[\\r\\n])${num} 0 obj`, 'g');
  let start = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) start = m.index + m[0].length;
  if (start < 0) throw new PdfAppendError(`PDF object ${num} not found`);
  const end = src.indexOf('endobj', start);
  if (end < 0) throw new PdfAppendError(`PDF object ${num} is not terminated`);
  return src.slice(start, end);
}

/** Printable ASCII only (the standard fonts use WinAnsiEncoding); PDF string escapes applied. */
export function pdfString(text: string): string {
  const ascii = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '?');
  return `(${ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')})`;
}

const charWidth = (font: LineFont, size: number): number => (font === 'mono' ? 0.6 : font === 'bold' ? 0.58 : 0.52) * size;

/** Splits text so each piece fits the printable width. */
export function wrapLine(line: PdfLine): PdfLine[] {
  const font = line.font || 'regular';
  const size = line.size || 9;
  const max = Math.max(10, Math.floor((PAGE_WIDTH - 2 * MARGIN) / charWidth(font, size)));
  if (line.text.length <= max) return [line];
  const out: PdfLine[] = [];
  let rest = line.text;
  let first = true;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    if (cut <= max / 2) cut = max;
    out.push({ ...line, text: rest.slice(0, cut).trimEnd(), gapBefore: first ? line.gapBefore : 0 });
    rest = rest.slice(cut).trimStart();
    first = false;
  }
  if (rest) out.push({ ...line, text: rest, gapBefore: 0 });
  return out;
}

function layoutPages(lines: PdfLine[]): string[] {
  const fontRef: Record<LineFont, string> = { regular: '/SCR', bold: '/SCB', mono: '/SCM' };
  const pages: string[][] = [[]];
  let y = PAGE_HEIGHT - MARGIN;
  for (const line of lines.flatMap(wrapLine)) {
    const size = line.size || 9;
    const advance = (line.gapBefore || 0) + size * 1.35;
    if (y - advance < MARGIN) {
      pages.push([]);
      y = PAGE_HEIGHT - MARGIN;
    }
    y -= advance;
    pages[pages.length - 1].push(
      `BT ${fontRef[line.font || 'regular']} ${size} Tf ${MARGIN} ${y.toFixed(2)} Td ${pdfString(line.text)} Tj ET`,
    );
  }
  return pages.map((ops) => ops.join('\n'));
}

export function appendPages(pdf: Buffer, lines: PdfLine[]): Buffer {
  const src = pdf.toString('latin1');
  if (!src.startsWith('%PDF-')) throw new PdfAppendError('Not a PDF');
  const trailer = parseTrailer(src);
  const catalog = objectBody(src, trailer.root);
  const pagesRef = /\/Pages\s+(\d+)\s+0\s+R/.exec(catalog);
  if (!pagesRef) throw new PdfAppendError('PDF catalog has no /Pages');
  const pagesNum = Number(pagesRef[1]);
  const pagesBody = objectBody(src, pagesNum);
  const count = /\/Count\s+(\d+)/.exec(pagesBody);
  const kids = /\/Kids\s*\[([^\]]*)\]/.exec(pagesBody);
  if (!count || !kids) throw new PdfAppendError('PDF page tree root lacks /Count or /Kids');

  const contents = layoutPages(lines);
  let next = trailer.size;
  const fonts = { SCR: next++, SCB: next++, SCM: next++ };
  const pageObjs = contents.map(() => ({ page: next++, content: next++ }));

  const objects: Array<{ num: number; body: string }> = [
    { num: fonts.SCR, body: '<<\n/Type /Font\n/Subtype /Type1\n/BaseFont /Helvetica\n/Encoding /WinAnsiEncoding\n>>' },
    { num: fonts.SCB, body: '<<\n/Type /Font\n/Subtype /Type1\n/BaseFont /Helvetica-Bold\n/Encoding /WinAnsiEncoding\n>>' },
    { num: fonts.SCM, body: '<<\n/Type /Font\n/Subtype /Type1\n/BaseFont /Courier\n/Encoding /WinAnsiEncoding\n>>' },
  ];
  pageObjs.forEach((p, i) => {
    const stream = contents[i];
    objects.push({
      num: p.content,
      body: `<<\n/Length ${Buffer.byteLength(stream, 'latin1')}\n>>\nstream\n${stream}\nendstream`,
    });
    objects.push({
      num: p.page,
      body:
        `<<\n/Type /Page\n/Parent ${pagesNum} 0 R\n/MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}]\n/Contents ${p.content} 0 R\n`
        + `/Resources <<\n/ProcSet [/PDF /Text]\n/Font <<\n/SCR ${fonts.SCR} 0 R\n/SCB ${fonts.SCB} 0 R\n/SCM ${fonts.SCM} 0 R\n>>\n>>\n>>`,
    });
  });
  const newKids = `${kids[1].trim()} ${pageObjs.map((p) => `${p.page} 0 R`).join(' ')}`.trim();
  const newPagesBody = pagesBody
    .replace(/\/Count\s+\d+/, `/Count ${Number(count[1]) + pageObjs.length}`)
    .replace(/\/Kids\s*\[[^\]]*\]/, `/Kids [${newKids}]`)
    .trim();
  objects.push({ num: pagesNum, body: newPagesBody });

  let body = src.endsWith('\n') ? '' : '\n';
  const offsets = new Map<number, number>();
  for (const obj of objects) {
    offsets.set(obj.num, pdf.length + Buffer.byteLength(body, 'latin1'));
    body += `${obj.num} 0 obj\n${obj.body}\nendobj\n`;
  }
  const xrefOffset = pdf.length + Buffer.byteLength(body, 'latin1');
  const entry = (num: number) => `${String(offsets.get(num)).padStart(10, '0')} 00000 n \n`;
  const firstNew = trailer.size;
  let xref = `xref\n${pagesNum} 1\n${entry(pagesNum)}${firstNew} ${next - firstNew}\n`;
  for (let n = firstNew; n < next; n += 1) xref += entry(n);
  const trailerDict = [
    `/Size ${next}`,
    `/Root ${trailer.root} 0 R`,
    trailer.info !== undefined ? `/Info ${trailer.info} 0 R` : '',
    trailer.id ? `/ID ${trailer.id}` : '',
    `/Prev ${trailer.prevXref}`,
  ].filter(Boolean).join('\n');
  body += `${xref}trailer\n<<\n${trailerDict}\n>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(body, 'latin1')]);
}

/**
 * Structural check used by verification and tests: every object the last xref section lists sits
 * at its stated offset, and /Prev points at an earlier xref.
 */
export function checkLastXref(pdf: Buffer): { ok: boolean; objects: number; prev?: number } {
  const src = pdf.toString('latin1');
  const startIdx = src.lastIndexOf('startxref');
  const m = /startxref\s+(\d+)/.exec(src.slice(startIdx));
  if (!m) return { ok: false, objects: 0 };
  const xrefAt = Number(m[1]);
  if (src.slice(xrefAt, xrefAt + 4) !== 'xref') return { ok: false, objects: 0 };
  const trailerAt = src.indexOf('trailer', xrefAt);
  const lines = src.slice(xrefAt + 4, trailerAt).split('\n').map((l) => l.trim()).filter(Boolean);
  let objects = 0;
  for (let i = 0; i < lines.length;) {
    const [startStr, countStr] = lines[i].split(/\s+/);
    const start = Number(startStr);
    const n = Number(countStr);
    for (let k = 0; k < n; k += 1) {
      const [off, , kind] = lines[i + 1 + k].split(/\s+/);
      if (kind === 'n') {
        const at = Number(off);
        if (!src.startsWith(`${start + k} 0 obj`, at)) return { ok: false, objects };
        objects += 1;
      }
    }
    i += 1 + n;
  }
  const prev = /\/Prev\s+(\d+)/.exec(src.slice(trailerAt, startIdx));
  const prevOk = !prev || (Number(prev[1]) < xrefAt && src.slice(Number(prev[1]), Number(prev[1]) + 4) === 'xref');
  return { ok: prevOk, objects, prev: prev ? Number(prev[1]) : undefined };
}
