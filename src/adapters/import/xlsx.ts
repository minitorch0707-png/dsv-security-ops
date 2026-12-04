/**
 * Minimal, dependency-free .xlsx reader (first worksheet only), enough for a Microsoft Forms
 * "Open in Excel" download. Reads shared strings, inline strings and numbers; ignores styles.
 * Bounded: refuses archives that expand beyond MAX_BYTES.
 */
import zlib from 'node:zlib';

export type Cell = string | number | null;
const MAX_BYTES = 64 * 1024 * 1024;

function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This is not an Excel (.xlsx) file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt Excel file.');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    const ds = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(ds, ds + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: MAX_BYTES }) : null;
    if (!data) throw new Error('Unsupported Excel compression.');
    total += data.length;
    if (total > MAX_BYTES) throw new Error('Excel file is too large.');
    files.set(name, data);
  }
  return files;
}

const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
const textOf = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unesc(m[1])).join('');
const colIndex = (ref: string) => { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)![0]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

export function readXlsx(buf: Buffer): Cell[][] {
  const files = unzip(buf);
  const wb = files.get('xl/workbook.xml')?.toString('utf8');
  if (!wb) throw new Error('This is not an Excel (.xlsx) file.');
  const rid = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb)?.[1];
  const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  let target = rid ? new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*>`).exec(rels)?.[0].match(/Target="([^"]+)"/)?.[1] : undefined;
  target = target ? 'xl/' + target.replace(/^\/?(xl\/)?/, '') : 'xl/worksheets/sheet1.xml';
  const sheet = files.get(target)?.toString('utf8');
  if (!sheet) throw new Error('The Excel file has no worksheet.');
  const sst = files.get('xl/sharedStrings.xml')?.toString('utf8');
  const shared = sst ? [...sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1])) : [];
  const rows: Cell[][] = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: Cell[] = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let val: Cell = null;
      if (t === 'inlineStr') val = textOf(body);
      else if (v !== undefined) val = t === 's' ? shared[+v] ?? '' : t === 'str' || t === 'e' ? unesc(v) : t === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : Number(v);
      const idx = ref ? colIndex(ref) : row.length;
      while (row.length < idx) row.push(null);
      row[idx] = val;
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null; // blank cells are holes in sparse XML
    rows.push(row);
  }
  return rows;
}
