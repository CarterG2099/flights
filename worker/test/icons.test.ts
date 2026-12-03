import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

async function asset(path: string): Promise<Response> {
  return (env as unknown as { ASSETS: Fetcher }).ASSETS.fetch(`https://flights.test${path}`);
}

/** Decodes an 8-bit, non-interlaced PNG, unfiltering only the "none" and "sub"/"up" filters the icon script and most tools write. */
async function decode(bytes: Uint8Array): Promise<{ size: number; colorType: number; pixel: (x: number, y: number) => number[] }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint32(16);
  const colorType = bytes[25]!;
  const channels = colorType === 6 ? 4 : 3;
  const idat: Uint8Array[] = [];
  for (let at = 8; at < bytes.length; ) {
    const len = view.getUint32(at);
    const kind = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (kind === 'IDAT') idat.push(bytes.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const stride = size * channels;
  const rows: Uint8Array[] = [];
  for (let y = 0; y < size; y++) {
    const filter = raw[y * (stride + 1)]!;
    const row = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      if (filter === 1) row[i] = (row[i]! + (i >= channels ? row[i - channels]! : 0)) & 255;
      if (filter === 2) row[i] = (row[i]! + (y > 0 ? rows[y - 1]![i]! : 0)) & 255;
    }
    rows.push(row);
  }
  return { size, colorType, pixel: (x, y) => [...rows[y]!.subarray(x * channels, (x + 1) * channels)] };
}

describe('tab icon', () => {
  // Without a link Chrome asks for /favicon.ico, and the single-page fallback answers with the HTML page.
  it('links the page to a real PNG icon', async () => {
    const html = await (await asset('/')).text();
    const href = html.match(/<link rel="icon" href="([^"]+)" type="image\/png">/)?.[1];
    expect(href).toBeDefined();
    const res = await asset(href!);
    expect(res.headers.get('content-type')).toBe('image/png');
  });
});

describe('notification icons', () => {
  it('uses its own badge for the status bar, not the app icon', async () => {
    const sw = await (await asset('/sw.js')).text();
    expect(sw).toContain("badge: '/badge-96.png'");
    expect(sw).toContain("icon: '/icon-192.png'");
  });

  // Android draws the badge from its transparency alone; an opaque badge is a white square.
  it('has a badge that is a white plane on a see-through background', async () => {
    const res = await asset('/badge-96.png');
    expect(res.headers.get('content-type')).toBe('image/png');
    const png = await decode(new Uint8Array(await res.arrayBuffer()));
    expect(png.size).toBe(96);
    expect(png.colorType).toBe(6);

    let clear = 0;
    let solid = 0;
    for (let y = 0; y < png.size; y++) {
      for (let x = 0; x < png.size; x++) {
        const [r, g, b, a] = png.pixel(x, y);
        if (a === 0) clear++;
        if (a === 255) {
          solid++;
          expect([r, g, b]).toEqual([255, 255, 255]);
        }
      }
    }
    expect(png.pixel(0, 0)[3]).toBe(0);
    expect(png.pixel(48, 48)[3]).toBe(255);
    // A plane, not a square: most of it is see-through, but a good part is drawn.
    expect(clear / 96 ** 2).toBeGreaterThan(0.4);
    expect(solid / 96 ** 2).toBeGreaterThan(0.15);
  });
});
