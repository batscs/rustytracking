/**
 * Look of a client's report, taken from the website's favicon: the accent colour, and the
 * icon itself for the cover if it is sharp enough to print. Both follow fixed rules, so the
 * same icon always gives the same result.
 */

export type ReportBrand = {
  icon: string;
  accent: string;
  /** The icon fills its corners, so it needs rounded ones to not look pasted onto the page. */
  tile: boolean;
};
export const NO_BRAND: ReportBrand = { icon: '', accent: '', tile: false };

/** Smaller icons still give a colour, but would look blurred on paper. */
const MIN_PRINT_SIDE = 128;

const MAX_SIDE = 600;

/** Linear value of an sRGB channel (0–255). */
const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
/** WCAG contrast of a colour on white paper. */
const contrast = (c: number[]) => 1.05 / (0.2126 * linear(c[0]) + 0.7152 * linear(c[1]) + 0.0722 * linear(c[2]) + 0.05);

function draw(source: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return { canvas, data: g.getImageData(0, 0, canvas.width, canvas.height).data };
}

/**
 * The most common hue of the icon, preferring shades that are readable on white, darkened
 * until text in it is readable too. Empty for icons without colour.
 */
function accentOf(px: Uint8ClampedArray): string {
  type Pixel = { c: number[]; bin: number; weight: number };
  let pixels: Pixel[] = [];
  for (let i = 0; i < px.length; i += 4) {
    const c = [px[i], px[i + 1], px[i + 2]];
    const max = Math.max(...c);
    const chroma = max - Math.min(...c);
    if (px[i + 3] < 128 || chroma < 64) continue;
    const [r, g, b] = c;
    const sixth = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    pixels.push({ c, bin: Math.floor(sixth * 4) % 24, weight: (chroma * px[i + 3]) / 65025 });
  }
  if (pixels.length < 20) return '';
  const sum = (list: Pixel[]) => list.reduce((s, p) => s + p.weight, 0);
  const readable = pixels.filter(p => contrast(p.c) >= 4.5);
  if (sum(readable) >= 0.15 * sum(pixels)) pixels = readable;

  const bins = new Array<number>(24).fill(0);
  for (const p of pixels) bins[p.bin] += p.weight;
  const score = bins.map((v, i) => v + 0.5 * (bins[(i + 23) % 24] + bins[(i + 1) % 24]));
  // Only a hue that is present itself can win, not one that merely has strong neighbours.
  const best = score.reduce((b, v, i) => (bins[i] > 0 && (b < 0 || v > score[b]) ? i : b), -1);
  const chosen = pixels.filter(p => p.bin === best);
  const total = sum(chosen);
  let colour = [0, 1, 2].map(k => chosen.reduce((s, p) => s + p.c[k] * p.weight, 0) / total);
  while (contrast(colour) < 5.5) colour = colour.map(v => v * 0.97);
  return `#${colour.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

export async function loadReportBrand(websiteId: string): Promise<ReportBrand> {
  const response = await fetch(`/api/websites/${websiteId}/favicon`);
  if (!response.ok) return NO_BRAND;
  const file = await response.blob();
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // SVGs without a size report 0; vector files are drawn large enough for print.
    const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1;
    const vector = file.type === 'image/svg+xml';
    const longest = vector ? MAX_SIDE : Math.min(MAX_SIDE, Math.max(img.naturalWidth, img.naturalHeight));
    const w = ratio >= 1 ? longest : longest * ratio;
    const full = document.createElement('canvas');
    full.width = Math.max(1, Math.round(w));
    full.height = Math.max(1, Math.round(w / ratio));
    const g = full.getContext('2d', { willReadFrequently: true })!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, full.width, full.height);
    const px = g.getImageData(0, 0, full.width, full.height).data;

    // Transparent or white margins would push the icon out of line with the text.
    let [x0, y0, x1, y1] = [full.width, full.height, -1, -1];
    for (let y = 0; y < full.height; y++) {
      for (let x = 0; x < full.width; x++) {
        const i = (y * full.width + x) * 4;
        if (px[i + 3] < 8 || (px[i] > 250 && px[i + 1] > 250 && px[i + 2] > 250)) continue;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
    if (x1 < 0) return NO_BRAND;
    const [cw, ch] = [x1 - x0 + 1, y1 - y0 + 1];

    const small = Math.min(1, 160 / Math.max(cw, ch));
    const accent = accentOf(draw(full, x0, y0, cw, ch, cw * small, ch * small).data);
    const icon = vector || longest >= MIN_PRINT_SIDE ? draw(full, x0, y0, cw, ch, cw, ch).canvas.toDataURL('image/png') : '';
    const tile = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].every(([x, y]) => px[(y * full.width + x) * 4 + 3] > 128);
    return { icon, accent, tile };
  } finally {
    URL.revokeObjectURL(url);
  }
}
