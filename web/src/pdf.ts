/**
 * Writes the report's sheets straight into a PDF file, without the print dialog.
 *
 * The browser has already laid the sheets out; this reads where every letter, line, shape
 * and picture stands and writes the same into a PDF. Text stays text (searchable, sharp),
 * charts stay vectors. Only signs the report's own fonts lack are drawn as pictures.
 */
import gelasio700 from '@fontsource/gelasio/files/gelasio-latin-700-normal.woff?url';
import gelasio700ext from '@fontsource/gelasio/files/gelasio-latin-ext-700-normal.woff?url';
import sans400 from './fonts/report-sans-400.woff?url';
import sans600 from './fonts/report-sans-600.woff?url';
import sans700 from './fonts/report-sans-700.woff?url';

/** A4 in points. */
const PAGE = { width: 595.276, height: 841.89 };
/** Points per CSS pixel. */
const PT = 0.75;

const num = (n: number) => String(Math.round(n * 1000) / 1000 || 0);
const hex = (n: number, digits = 4) => n.toString(16).toUpperCase().padStart(digits, '0');
const utf16 = (s: string) => Array.from({ length: s.length }, (_, i) => hex(s.charCodeAt(i))).join('');

function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function pipe(data: Uint8Array, through: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(through as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const deflate = (data: Uint8Array) => pipe(data, new CompressionStream('deflate'));

// ---------------------------------------------------------------------------
// Fonts
// ---------------------------------------------------------------------------

/** What a PDF needs of a TrueType font; the rest stays out of the file. */
const TABLES = ['cvt ', 'fpgm', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'prep'];

type Font = {
  /** Resource name in the PDF. */
  name: string;
  file: Uint8Array;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  box: number[];
  glyph: (code: number, tabular: boolean) => number;
  /** In thousandths of the font size. */
  width: (glyph: number) => number;
  /** Glyphs in use and the text they stand for. */
  used: Map<number, string>;
};

/** Characters a font may lack, and what looks the same. */
const ALIKE: Record<number, number> = { 0x2212: 0x2013, 0x202f: 0x20, 0x2009: 0x20, 0xa0: 0x20, 0x2011: 0x2d };

async function loadFont(url: string, name: string): Promise<Font> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Font ${name}: ${response.status}`);
  const woff = new Uint8Array(await response.arrayBuffer());
  const head = new DataView(woff.buffer);
  if (head.getUint32(0) !== 0x774f4646) throw new Error(`Font ${name}: not a WOFF file`);
  const tables: Record<string, Uint8Array> = {};
  for (let i = 0; i < head.getUint16(12); i++) {
    const at = 44 + i * 20;
    const tag = String.fromCharCode(...woff.subarray(at, at + 4));
    const [offset, packed, size] = [head.getUint32(at + 4), head.getUint32(at + 8), head.getUint32(at + 12)];
    const data = woff.slice(offset, offset + packed);
    tables[tag] = packed < size ? await pipe(data, new DecompressionStream('deflate')) : data;
  }
  const view = (tag: string) => new DataView(tables[tag].buffer, tables[tag].byteOffset, tables[tag].byteLength);
  const unitsPerEm = view('head').getUint16(18);
  const hhea = view('hhea');
  const hmtx = view('hmtx');
  const metrics = hhea.getUint16(34);

  // Character map, format 4: enough for everything in the basic plane.
  const map = new Map<number, number>();
  const cmap = view('cmap');
  for (let i = 0; i < cmap.getUint16(2); i++) {
    const at = cmap.getUint32(4 + i * 8 + 4);
    if (cmap.getUint16(at) !== 4) continue;
    const segments = cmap.getUint16(at + 6) / 2;
    for (let s = 0; s < segments; s++) {
      const end = cmap.getUint16(at + 14 + s * 2);
      const start = cmap.getUint16(at + 16 + (segments + s) * 2);
      const delta = cmap.getUint16(at + 16 + (2 * segments + s) * 2);
      const rangeAt = at + 16 + (3 * segments + s) * 2;
      const range = cmap.getUint16(rangeAt);
      for (let c = start; c <= end && c < 0xffff; c++) {
        let g = range ? cmap.getUint16(rangeAt + range + (c - start) * 2) : c;
        if (g || !range) g = (g + delta) & 0xffff;
        if (g) map.set(c, g);
      }
    }
    break;
  }

  const figures = tables.GSUB ? figureGlyphs(view('GSUB')) : (g: number) => g;

  // Put together again as a plain TrueType file.
  const tags = TABLES.filter(tag => tables[tag]);
  const start = 12 + tags.length * 16;
  const size = tags.reduce((n, tag) => n + ((tables[tag].length + 3) & ~3), start);
  const file = new Uint8Array(size);
  const out = new DataView(file.buffer);
  const power = Math.floor(Math.log2(tags.length));
  out.setUint32(0, 0x00010000);
  out.setUint16(4, tags.length);
  out.setUint16(6, 16 << power);
  out.setUint16(8, power);
  out.setUint16(10, tags.length * 16 - (16 << power));
  let offset = start;
  tags.forEach((tag, i) => {
    file.set(latin1(tag), 12 + i * 16);
    file.set(tables[tag], offset);
    let sum = 0;
    for (let k = offset; k < offset + tables[tag].length; k += 4) sum = (sum + out.getUint32(k)) >>> 0;
    out.setUint32(16 + i * 16, sum);
    out.setUint32(20 + i * 16, offset);
    out.setUint32(24 + i * 16, tables[tag].length);
    offset += (tables[tag].length + 3) & ~3;
  });

  return {
    name,
    file,
    unitsPerEm,
    ascent: hhea.getInt16(4) / unitsPerEm,
    descent: hhea.getInt16(6) / unitsPerEm,
    box: [36, 38, 40, 42].map(at => (view('head').getInt16(at) * 1000) / unitsPerEm),
    glyph: (code, tabular) => {
      const g = map.get(code) ?? map.get(ALIKE[code]) ?? 0;
      return tabular && code >= 0x30 && code <= 0x39 ? figures(g) : g;
    },
    width: g => (hmtx.getUint16(Math.min(g, metrics - 1) * 4) * 1000) / unitsPerEm,
    used: new Map(),
  };
}

/** Swaps a figure for its lining, equally wide form, as `font-variant-numeric` does on the page. */
function figureGlyphs(v: DataView): (glyph: number) => number {
  const features = v.getUint16(6);
  const lookups = v.getUint16(8);
  const wanted = new Set<number>();
  for (let i = 0; i < v.getUint16(features); i++) {
    const at = features + 2 + i * 6;
    const tag = String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
    if (tag !== 'lnum' && tag !== 'tnum') continue;
    const feature = features + v.getUint16(at + 4);
    for (let k = 0; k < v.getUint16(feature + 2); k++) wanted.add(v.getUint16(feature + 4 + k * 2));
  }
  const covered = (at: number, glyph: number): number => {
    const n = v.getUint16(at + 2);
    for (let i = 0; i < n; i++) {
      if (v.getUint16(at) === 1) {
        if (v.getUint16(at + 4 + i * 2) === glyph) return i;
      } else {
        const range = at + 4 + i * 6;
        const first = v.getUint16(range);
        if (glyph >= first && glyph <= v.getUint16(range + 2)) return v.getUint16(range + 4) + glyph - first;
      }
    }
    return -1;
  };
  const order = [...wanted].sort((a, b) => a - b);
  return glyph => {
    for (const index of order) {
      const lookup = lookups + v.getUint16(lookups + 2 + index * 2);
      for (let k = 0; k < v.getUint16(lookup + 4); k++) {
        let sub = lookup + v.getUint16(lookup + 6 + k * 2);
        let type = v.getUint16(lookup);
        if (type === 7) {
          type = v.getUint16(sub + 2);
          sub += v.getUint32(sub + 4);
        }
        if (type !== 1) continue;
        const at = covered(sub + v.getUint16(sub + 2), glyph);
        if (at < 0) continue;
        glyph = v.getUint16(sub) === 1 ? (glyph + v.getUint16(sub + 4)) & 0xffff : v.getUint16(sub + 6 + at * 2);
        break;
      }
    }
    return glyph;
  };
}

// ---------------------------------------------------------------------------
// File
// ---------------------------------------------------------------------------

class PdfFile {
  private objects: (Uint8Array | null)[] = [];

  /** Reserves a number for an object written later. */
  reserve(): number {
    return this.objects.push(null);
  }
  put(body: string, id = this.reserve()): number {
    this.objects[id - 1] = latin1(body);
    return id;
  }
  async stream(dict: string, data: Uint8Array): Promise<number> {
    const packed = await deflate(data);
    const head = latin1(`<<${dict}/Filter/FlateDecode/Length ${packed.length}>>stream\n`);
    const tail = latin1('\nendstream');
    const all = new Uint8Array(head.length + packed.length + tail.length);
    all.set(head);
    all.set(packed, head.length);
    all.set(tail, head.length + packed.length);
    const id = this.reserve();
    this.objects[id - 1] = all;
    return id;
  }
  finish(root: number, info: number): Blob {
    const parts: Uint8Array[] = [];
    let size = 0;
    const add = (part: Uint8Array) => {
      parts.push(part);
      size += part.length;
    };
    add(latin1('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'));
    const offsets = this.objects.map((body, i) => {
      const at = size;
      add(latin1(`${i + 1} 0 obj\n`));
      add(body ?? latin1('null'));
      add(latin1('\nendobj\n'));
      return at;
    });
    const xref = size;
    const rows = offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
    const count = offsets.length + 1;
    add(latin1(`xref\n0 ${count}\n0000000000 65535 f \n${rows}trailer\n<</Size ${count}/Root ${root} 0 R/Info ${info} 0 R>>\nstartxref\n${xref}\n%%EOF\n`));
    return new Blob(parts as BlobPart[], { type: 'application/pdf' });
  }
}

async function putFont(pdf: PdfFile, font: Font): Promise<number> {
  const file = await pdf.stream(`/Length1 ${font.file.length}`, font.file);
  const glyphs = [...font.used].sort((a, b) => a[0] - b[0]);
  const name = `Report${font.name}`;
  const descriptor = pdf.put(
    `<</Type/FontDescriptor/FontName/${name}/Flags 32/FontBBox[${font.box.map(num).join(' ')}]/ItalicAngle 0` +
      `/Ascent ${num(font.ascent * 1000)}/Descent ${num(font.descent * 1000)}/CapHeight 700/StemV 90/FontFile2 ${file} 0 R>>`,
  );
  const widths = glyphs.map(([g]) => `${g}[${num(font.width(g))}]`).join('');
  const descendant = pdf.put(
    `<</Type/Font/Subtype/CIDFontType2/BaseFont/${name}/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>` +
      `/FontDescriptor ${descriptor} 0 R/DW 1000/W[${widths}]/CIDToGIDMap/Identity>>`,
  );
  // Which text the glyphs stand for: makes the file searchable and lets text be copied.
  let map = '/CIDInit/ProcSet findresource begin 12 dict begin begincmap/CMapName/R def/CMapType 2 def\n1 begincodespacerange<0000><FFFF>endcodespacerange\n';
  for (let i = 0; i < glyphs.length; i += 100) {
    const part = glyphs.slice(i, i + 100);
    map += `${part.length} beginbfchar\n${part.map(([g, text]) => `<${hex(g)}><${utf16(text)}>`).join('\n')}\nendbfchar\n`;
  }
  map += 'endcmap CMapName currentdict/CMap defineresource pop end end';
  const unicode = await pdf.stream('', latin1(map));
  return pdf.put(`<</Type/Font/Subtype/Type0/BaseFont/${name}/Encoding/Identity-H/DescendantFonts[${descendant} 0 R]/ToUnicode ${unicode} 0 R>>`);
}

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------

type Colour = { rgb: string; alpha: number };

const colours = new Map<string, Colour | null>();
/** Null when nothing would be visible. */
function colour(css: string): Colour | null {
  const known = colours.get(css);
  if (known !== undefined) return known;
  let parts = /^rgba?\(/.test(css) ? (css.match(/[\d.]+/g) ?? []).map(Number) : [];
  if (parts.length < 3 && css !== 'none' && css !== 'transparent') {
    // Newer notations such as color(srgb …): the browser translates them.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const c = canvas.getContext('2d')!;
    c.fillStyle = css;
    c.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
    parts = [r, g, b, a / 255];
  }
  const alpha = parts[3] ?? 1;
  const out = parts.length < 3 || alpha === 0 ? null : { rgb: parts.slice(0, 3).map(n => num(n / 255)).join(' '), alpha };
  colours.set(css, out);
  return out;
}

/** Distance of a control point that turns a Bézier curve into a quarter circle. */
const ROUND = 0.5523;

/** Rectangle with a radius per corner (top left, top right, bottom right, bottom left), y pointing down. */
function boxPath(x: number, y: number, w: number, h: number, radii: number[] = [0, 0, 0, 0]): string {
  const [a, b, c, d] = radii.map(r => Math.min(r, w / 2, h / 2));
  const p = (...n: number[]) => n.map(num).join(' ');
  if (!a && !b && !c && !d) return `${p(x, y, w, h)} re `;
  const k = 1 - ROUND;
  const [r, f] = [x + w, y + h];
  return (
    `${p(x + a, y)} m ${p(r - b, y)} l ${p(r - b * k, y, r, y + b * k, r, y + b)} c ` +
    `${p(r, f - c)} l ${p(r, f - c * k, r - c * k, f, r - c, f)} c ` +
    `${p(x + d, f)} l ${p(x + d * k, f, x, f - d * k, x, f - d)} c ` +
    `${p(x, y + a)} l ${p(x, y + a * k, x + a * k, y, x + a, y)} c h `
  );
}

/** The path commands the report's charts and icons use. */
function svgPath(d: string): string {
  let out = '';
  let [x, y, sx, sy] = [0, 0, 0, 0];
  for (const [, letter, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? []).map(Number);
    const up = letter.toUpperCase();
    const relative = letter !== up;
    const size = { M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6 }[up];
    if (up === 'Z') {
      out += 'h ';
      [x, y] = [sx, sy];
      continue;
    }
    if (!size) throw new Error(`Path command ${letter} is not supported`);
    for (let i = 0; i + size <= n.length; i += size) {
      const [ox, oy] = relative ? [x, y] : [0, 0];
      if (up === 'H') x = ox + n[i];
      else if (up === 'V') y = oy + n[i];
      const at = n.slice(i, i + size).map((v, k) => v + (k % 2 ? oy : ox));
      if (up === 'Q') {
        const [qx, qy, ex, ey] = at;
        out += [x + ((qx - x) * 2) / 3, y + ((qy - y) * 2) / 3, ex + ((qx - ex) * 2) / 3, ey + ((qy - ey) * 2) / 3, ex, ey].map(num).join(' ') + ' c ';
        [x, y] = [ex, ey];
      } else if (up === 'C') {
        out += at.map(num).join(' ') + ' c ';
        [x, y] = [at[4], at[5]];
      } else {
        if (up === 'M' || up === 'L') [x, y] = at;
        const move = up === 'M' && i === 0;
        if (move) [sx, sy] = [x, y];
        out += `${num(x)} ${num(y)} ${move ? 'm' : 'l'} `;
      }
    }
  }
  return out;
}

type Char = { text: string; x: number; right: number; top: number; bottom: number };

class Sheet {
  private out: string[] = [];
  private alphas = new Set<number>();
  private links: string[] = [];
  private box: DOMRect;
  /** Points per screen pixel. */
  private k: number;

  constructor(
    private element: HTMLElement,
    private fonts: Record<string, Font[]>,
    private image: (key: string, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) => Promise<string>,
  ) {
    this.box = element.getBoundingClientRect();
    this.k = PAGE.width / this.box.width;
  }

  private x = (screen: number) => (screen - this.box.left) * this.k;
  private y = (screen: number) => PAGE.height - (screen - this.box.top) * this.k;

  private alpha(a: number): string {
    if (a >= 1) return '';
    this.alphas.add(Math.round(a * 1000));
    return `/A${Math.round(a * 1000)} gs `;
  }

  /** Draws in screen pixels with y pointing down, like the page itself. */
  private paint(path: string, fill: Colour | null, stroke?: { colour: Colour; width: number } | null) {
    if (!fill && !stroke) return;
    const { k } = this;
    this.out.push(
      `q ${this.alpha((fill ?? stroke!.colour).alpha)}${num(k)} 0 0 ${num(-k)} ${num(-this.box.left * k)} ${num(PAGE.height + this.box.top * k)} cm ` +
        `${fill ? `${fill.rgb} rg ` : ''}${stroke ? `${stroke.colour.rgb} RG ${num(stroke.width)} w ` : ''}${path}${fill && stroke ? 'B' : fill ? 'f' : 'S'} Q`,
    );
  }

  private async picture(key: string, r: { left: number; top: number; width: number; height: number }, draw: (c: CanvasRenderingContext2D, scale: number) => void) {
    // About 480 dots per inch on paper.
    const scale = Math.min(5, 1600 / Math.max(r.width, r.height));
    const [w, h] = [Math.max(1, Math.round(r.width * scale)), Math.max(1, Math.round(r.height * scale))];
    const name = await this.image(`${key}|${w}x${h}`, w, h, c => draw(c, scale));
    this.out.push(`q ${num(r.width * this.k)} 0 0 ${num(r.height * this.k)} ${num(this.x(r.left))} ${num(this.y(r.top + r.height))} cm /${name} Do Q`);
  }

  async walk(node: Element = this.element): Promise<void> {
    const cs = getComputedStyle(node);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    if (node instanceof SVGSVGElement) {
      for (const shape of node.querySelectorAll<SVGGraphicsElement>('path, rect, circle, line, text')) this.svg(shape);
      return;
    }
    const r = node.getBoundingClientRect();
    const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(v => parseFloat(v) || 0);
    const background = colour(cs.backgroundColor);
    if (background && node !== this.element && r.width > 0 && r.height > 0) this.paint(boxPath(r.left, r.top, r.width, r.height, radii), background);
    if (node instanceof HTMLImageElement) await this.img(node, cs, r, radii[0]);
    this.borders(cs, r, radii[0], node);
    if (node instanceof HTMLAnchorElement && node.href) {
      const url = node.href.replace(/[^\x21-\x7e]/g, encodeURIComponent).replace(/[\\()]/g, '\\$&');
      this.links.push(
        `<</Type/Annot/Subtype/Link/Border[0 0 0]/Rect[${[this.x(r.left), this.y(r.bottom), this.x(r.right), this.y(r.top)].map(num).join(' ')}]/A<</S/URI/URI(${url})>>>>`,
      );
    }
    if (cs.display === 'list-item' && cs.listStyleType === 'disc') {
      const size = parseFloat(cs.fontSize);
      const line = parseFloat(cs.lineHeight) || size * 1.5;
      this.paint(boxPath(r.left - size * 1.12, r.top + line / 2 - size * 0.1, size * 0.32, size * 0.32, Array(4).fill(size)), colour(cs.color));
    }
    for (const child of node.childNodes) {
      if (child instanceof Text) await this.text(child, node, cs);
      else if (child instanceof Element) await this.walk(child);
    }
  }

  private borders(cs: CSSStyleDeclaration, r: DOMRect, radius: number, node: Element) {
    const side = (name: 'Top' | 'Right' | 'Bottom' | 'Left') =>
      cs[`border${name}Style`] === 'none' ? 0 : parseFloat(cs[`border${name}Width`]) || 0;
    const [top, right, bottom, left] = [side('Top'), side('Right'), side('Bottom'), side('Left')];
    if (top && top === right && top === bottom && top === left) {
      const c = colour(cs.borderTopColor);
      const path = boxPath(r.left + top / 2, r.top + top / 2, r.width - top, r.height - top, Array(4).fill(Math.max(0, radius - top / 2)));
      if (c) this.paint(path, null, { colour: c, width: top });
    } else {
      if (top) this.paint(boxPath(r.left, r.top, r.width, top), colour(cs.borderTopColor));
      if (bottom) this.paint(boxPath(r.left, r.bottom - bottom, r.width, bottom), colour(cs.borderBottomColor));
      if (left) this.paint(boxPath(r.left, r.top, left, r.height), colour(cs.borderLeftColor));
      if (right) this.paint(boxPath(r.right - right, r.top, right, r.height), colour(cs.borderRightColor));
    }
    // The hairline around flags lies inside the picture.
    const line = node instanceof HTMLImageElement && cs.outlineStyle === 'solid' ? parseFloat(cs.outlineWidth) : 0;
    const c = line ? colour(cs.outlineColor) : null;
    if (c) this.paint(boxPath(r.left + line / 2, r.top + line / 2, r.width - line, r.height - line), null, { colour: c, width: line });
  }

  private async img(img: HTMLImageElement, cs: CSSStyleDeclaration, r: DOMRect, radius: number) {
    if (!img.complete || !r.width || !r.height) return;
    const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : r.width / r.height;
    let [w, h] = [r.width, r.height];
    if (cs.objectFit === 'contain') {
      if (w / h > ratio) w = h * ratio;
      else h = w / ratio;
    }
    const place = { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
    await this.picture(`${img.src}|${radius}`, place, (c, scale) => {
      if (radius > 0) {
        c.beginPath();
        c.roundRect(0, 0, c.canvas.width, c.canvas.height, radius * scale);
        c.clip();
      }
      c.imageSmoothingQuality = 'high';
      c.drawImage(img, 0, 0, c.canvas.width, c.canvas.height);
    });
  }

  private svg(shape: SVGGraphicsElement) {
    const cs = getComputedStyle(shape);
    const m = shape.getScreenCTM();
    if (!m || cs.display === 'none') return;
    if (shape instanceof SVGTextElement) {
      const text = shape.textContent ?? '';
      const chars: Char[] = [];
      for (let i = 0; i < text.length; i++) {
        const from = shape.getStartPositionOfChar(i).matrixTransform(m);
        chars.push({ text: text[i], x: from.x, right: shape.getEndPositionOfChar(i).matrixTransform(m).x, top: from.y, bottom: from.y });
      }
      this.line(chars, cs, () => chars[0].top, parseFloat(cs.fontSize) * m.a * this.k, colour(cs.fill));
      return;
    }
    const n = (name: string) => parseFloat(shape.getAttribute(name) ?? '0') || 0;
    let path: string;
    if (shape instanceof SVGPathElement) path = svgPath(shape.getAttribute('d') ?? '');
    else if (shape instanceof SVGRectElement) path = boxPath(n('x'), n('y'), n('width'), n('height'), Array(4).fill(n('rx')));
    else if (shape instanceof SVGCircleElement) path = boxPath(n('cx') - n('r'), n('cy') - n('r'), 2 * n('r'), 2 * n('r'), Array(4).fill(n('r')));
    else path = `${num(n('x1'))} ${num(n('y1'))} m ${num(n('x2'))} ${num(n('y2'))} l `;
    const fill = shape instanceof SVGLineElement ? null : colour(cs.fill);
    const stroke = colour(cs.stroke);
    if (!fill && !stroke) return;
    const { k } = this;
    const matrix = [m.a * k, -m.b * k, m.c * k, -m.d * k, this.x(m.e), this.y(m.f)].map(num).join(' ');
    const ends = `${cs.strokeLinecap === 'round' ? '1 J ' : ''}${cs.strokeLinejoin === 'round' ? '1 j ' : ''}`;
    this.out.push(
      `q ${this.alpha((fill ?? stroke!).alpha)}${matrix} cm ${fill ? `${fill.rgb} rg ` : ''}` +
        `${stroke ? `${stroke.rgb} RG ${num(parseFloat(cs.strokeWidth) || 1)} w ${ends}` : ''}${path}${fill && stroke ? 'B' : fill ? 'f' : 'S'} Q`,
    );
  }

  private async text(node: Text, parent: Element, cs: CSSStyleDeclaration) {
    if (!node.data.trim()) return;
    const range = document.createRange();
    let lines: Char[][] = [];
    let at = 0;
    for (const text of node.data) {
      range.setStart(node, at);
      at += text.length;
      range.setEnd(node, at);
      // At a line break there is an empty box on the line before as well.
      const r = [...range.getClientRects()].sort((a, b) => b.width - a.width)[0];
      if (!r || r.width === 0) {
        // Marks joined to the letter before.
        if (/\p{M}|\u200d|\ufe0f/u.test(text) && lines.length) lines[lines.length - 1][lines[lines.length - 1].length - 1].text += text;
        continue;
      }
      const line = lines[lines.length - 1];
      const last = line?.[line.length - 1];
      const char = { text, x: r.left, right: r.right, top: r.top, bottom: r.bottom };
      if (last && Math.abs((last.top + last.bottom) / 2 - (r.top + r.bottom) / 2) < r.height / 2) line.push(char);
      else lines.push([char]);
    }
    if (cs.textOverflow === 'ellipsis' && cs.whiteSpace.startsWith('nowrap')) {
      const limit = parent.getBoundingClientRect().right - parseFloat(cs.paddingRight);
      lines = lines.map(line => {
        if (line[line.length - 1].right <= limit + 0.5) return line;
        const dots = parseFloat(cs.fontSize) * 0.74;
        const kept = line.filter(c => c.right <= limit - dots);
        while (kept.length && !kept[kept.length - 1].text.trim()) kept.pop();
        const x = kept[kept.length - 1]?.right ?? line[0].x;
        return [...kept, { ...line[0], text: '…', x, right: x + dots }];
      });
    }
    const size = parseFloat(cs.fontSize);
    for (const line of lines) {
      const rest = this.line(line, cs, font => {
        // Browsers place letters on whole pixels below the top of their box.
        const own = line.find(c => font.glyph(c.text.codePointAt(0)!, false)) ?? line[0];
        return own.top + (Math.round(font.ascent * size) * this.box.width) / this.element.offsetWidth;
      }, size * PT, colour(cs.color));
      for (const run of rest) {
        const place = { left: run[0].x - 2, top: Math.min(...run.map(c => c.top)) - 2, width: 0, height: 0 };
        place.width = run[run.length - 1].right - place.left + 2;
        place.height = Math.max(...run.map(c => c.bottom)) - place.top + 2;
        const text = run.map(c => c.text).join('');
        const zoom = this.box.width / this.element.offsetWidth;
        const font = `${cs.fontWeight} ${size * zoom}px ${cs.fontFamily}`;
        await this.picture(`text|${text}|${font}|${cs.color}`, place, (c, scale) => {
          c.scale(scale, scale);
          c.font = font;
          c.fillStyle = cs.color;
          c.textBaseline = 'middle';
          c.fillText(text, 2, place.height / 2);
        });
      }
    }
  }

  /** Writes one line, every letter exactly where the browser put it. Returns what no font has. */
  private line(chars: Char[], cs: CSSStyleDeclaration, baseline: (font: Font) => number, size: number, ink: Colour | null): Char[][] {
    const family = /^['"]?gelasio/i.test(cs.fontFamily) ? 'serif' : 'sans';
    const weight = parseInt(cs.fontWeight) || 400;
    const fonts = family === 'serif' ? this.fonts.serif : weight >= 700 ? this.fonts.bold : weight >= 600 ? this.fonts.semibold : this.fonts.regular;
    const tabular = cs.fontVariantNumeric.includes('tabular');
    const missing: Char[][] = [];
    if (!ink || !chars.length) return missing;
    let run = null as { font: Font; x: number; end: number; body: string } | null;
    let gap = true;
    const y = this.y(baseline(fonts[0]));
    const flush = () => {
      if (run) this.out.push(`q ${this.alpha(ink.alpha)}BT ${ink.rgb} rg /${run.font.name} ${num(size)} Tf ${num(run.x)} ${num(y)} Td [${run.body}] TJ ET Q`);
      run = null;
    };
    for (const c of chars) {
      const code = c.text.codePointAt(0)!;
      const font = c.text.length > 1 ? undefined : fonts.find(f => f.glyph(code, false));
      if (!font) {
        flush();
        if (gap) missing.push([]);
        missing[missing.length - 1].push(c);
        gap = false;
        continue;
      }
      gap = true;
      const glyph = font.glyph(code, tabular);
      // A glyph standing in for another sign keeps its first meaning when text is copied.
      if (!font.used.has(glyph)) font.used.set(glyph, code === 0xa0 || code === 0x202f ? ' ' : c.text);
      const x = this.x(c.x);
      if (run?.font !== font) {
        flush();
        run = { font, x, end: x, body: '' };
      }
      const shift = ((run!.end - x) / size) * 1000;
      if (Math.abs(shift) > 0.5) {
        run!.body += num(shift);
        run!.end = x;
      }
      run!.body += `<${hex(glyph)}>`;
      run!.end += (font.width(glyph) * size) / 1000;
    }
    flush();
    return missing;
  }

  async finish(pdf: PdfFile, pages: number, resources: number): Promise<number> {
    const content = await pdf.stream('', latin1(this.out.join('\n')));
    return pdf.put(
      `<</Type/Page/Parent ${pages} 0 R/MediaBox[0 0 ${PAGE.width} ${PAGE.height}]/Resources ${resources} 0 R/Contents ${content} 0 R` +
        `${this.links.length ? `/Annots[${this.links.join('')}]` : ''}>>`,
    );
  }
  get transparency() {
    return this.alphas;
  }
}

/** Whether this browser can write the file itself. */
export const canWritePdf = () => typeof CompressionStream !== 'undefined' && 'roundRect' in CanvasRenderingContext2D.prototype;

/** The sheets inside `report` as a PDF file. */
export async function sheetsToPdf(report: HTMLElement, title: string): Promise<Blob> {
  // A copy in full size: on screen the sheets are shrunk, which rounds positions.
  const stage = report.cloneNode(false) as HTMLElement;
  stage.style.cssText += ';position:fixed;left:-20000px;top:0;width:210mm;overflow:visible;pointer-events:none';
  stage.setAttribute('aria-hidden', 'true');
  for (const sheet of report.querySelectorAll('.rp-strip .rp-sheet')) stage.append(sheet.cloneNode(true));
  document.body.append(stage);
  try {
    const [serif, serifExt, regular, semibold, bold] = await Promise.all([
      loadFont(gelasio700, 'Serif'),
      loadFont(gelasio700ext, 'SerifExt'),
      loadFont(sans400, 'Regular'),
      loadFont(sans600, 'Semibold'),
      loadFont(sans700, 'Bold'),
    ]);
    await Promise.all([...stage.querySelectorAll('img')].map(img => img.decode().catch(() => undefined)));
    await document.fonts.ready;
    const fonts = { serif: [serif, serifExt], regular: [regular], semibold: [semibold], bold: [bold] };

    const pdf = new PdfFile();
    const pictures = new Map<string, { name: string; id: number }>();
    const image = async (key: string, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) => {
      const known = pictures.get(key);
      if (known) return known.name;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const c = canvas.getContext('2d', { willReadFrequently: true })!;
      draw(c);
      const { data } = c.getImageData(0, 0, w, h);
      const rgb = new Uint8Array(w * h * 3);
      const mask = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        rgb.set(data.subarray(i * 4, i * 4 + 3), i * 3);
        mask[i] = data[i * 4 + 3];
      }
      const size = `/Type/XObject/Subtype/Image/Width ${w}/Height ${h}/BitsPerComponent 8`;
      const soft = mask.some(a => a < 255) ? `/SMask ${await pdf.stream(`${size}/ColorSpace/DeviceGray`, mask)} 0 R` : '';
      const picture = { name: `I${pictures.size + 1}`, id: await pdf.stream(`${size}/ColorSpace/DeviceRGB${soft}`, rgb) };
      pictures.set(key, picture);
      return picture.name;
    };

    const pages = pdf.reserve();
    const resources = pdf.reserve();
    const ids: number[] = [];
    const alphas = new Set<number>();
    for (const element of stage.querySelectorAll<HTMLElement>('.rp-sheet')) {
      const sheet = new Sheet(element, fonts, image);
      await sheet.walk();
      sheet.transparency.forEach(a => alphas.add(a));
      ids.push(await sheet.finish(pdf, pages, resources));
    }

    let named = '';
    for (const font of Object.values(fonts).flat()) if (font.used.size) named += `/${font.name} ${await putFont(pdf, font)} 0 R`;
    pdf.put(
      `<</Font<<${named}>>/XObject<<${[...pictures.values()].map(p => `/${p.name} ${p.id} 0 R`).join('')}>>` +
        `/ExtGState<<${[...alphas].map(a => `/A${a}<</ca ${a / 1000}/CA ${a / 1000}>>`).join('')}>>>>`,
      resources,
    );
    pdf.put(`<</Type/Pages/Count ${ids.length}/Kids[${ids.map(id => `${id} 0 R`).join(' ')}]>>`, pages);
    const root = pdf.put(`<</Type/Catalog/Pages ${pages} 0 R/Lang(${report.lang || 'en'})/ViewerPreferences<</DisplayDocTitle true>>>>`);
    const info = pdf.put(`<</Title<FEFF${utf16(title)}>>>`);
    return pdf.finish(root, info);
  } finally {
    stage.remove();
  }
}

export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name.replace(/\s+/g, ' ').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').trim();
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
