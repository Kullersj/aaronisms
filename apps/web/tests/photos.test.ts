import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_IMAGE_BYTES } from '@aaronisms/db/schemas';
import { imageBucket, isPrivateImage } from '@/lib/supabase/storage';

const stored: { bucket: string; path: string; bytes: Uint8Array; contentType: string }[] = [];

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, bytes: Uint8Array, options: { contentType: string }) => {
          stored.push({ bucket, path, bytes, contentType: options.contentType });
          return { error: null };
        },
      }),
    },
  }),
}));

const { storePhoto } = await import('@/lib/supabase/photos');

const file = (bytes: Uint8Array | Buffer, name = 'p.jpg') =>
  new File([new Uint8Array(bytes)], name);

async function makeAnimatedGif(width: number, height: number, pages: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * pages * 4);
  for (let p = 0; p < pages; p++) {
    const start = p * width * height * 4;
    for (let i = 0; i < width * height; i++) {
      raw[start + i * 4] = (p * 37) % 256;
      raw[start + i * 4 + 1] = (p * 83) % 256;
      raw[start + i * 4 + 2] = (p * 131) % 256;
      raw[start + i * 4 + 3] = 255;
    }
  }
  return sharp(raw, {
    raw: { width, height: height * pages, channels: 4, pageHeight: height },
  })
    .gif({ delay: Array(pages).fill(50), loop: 0 })
    .toBuffer();
}

function gifHeaderEnd(gif: Buffer): number {
  const packed = gif[10] ?? 0;
  const hasGct = (packed & 0x80) !== 0;
  const gctSize = hasGct ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
  return 13 + gctSize;
}

beforeEach(() => {
  stored.length = 0;
});

describe('image paths', () => {
  it('treats only the private/ prefix as the private bucket', () => {
    expect(isPrivateImage('private/a.jpg')).toBe(true);
    expect(isPrivateImage('entries/a.jpg')).toBe(false);
    expect(isPrivateImage('submissions/a.jpg')).toBe(false);
    expect(imageBucket('private/a.jpg')).toBe('aaronism-images-private');
    expect(imageBucket('submissions/a.jpg')).toBe('aaronism-images');
  });
});

describe('storePhoto', () => {
  it('strips EXIF, applies the orientation and scales down', async () => {
    const original = await sharp({
      create: { width: 3000, height: 1000, channels: 3, background: '#c00' },
    })
      .withExif({ IFD0: { Make: 'SecretCam' } })
      .jpeg()
      .toBuffer();
    expect((await sharp(original).metadata()).exif).toBeDefined();

    const path = await storePhoto(file(original), 'private');
    expect(path).toMatch(/^private\/[0-9a-f-]{36}\.jpg$/);
    const [object] = stored;
    expect(object?.bucket).toBe('aaronism-images-private');
    expect(object?.contentType).toBe('image/jpeg');
    const meta = await sharp(object?.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.width).toBe(2400);
    expect(meta.height).toBe(800);
  });

  it('stores a public photo under entries/ with a random name', async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
      .png()
      .toBuffer();
    const first = await storePhoto(file(png, 'a.png'), 'public');
    const second = await storePhoto(file(png, 'a.png'), 'public');
    expect(first).toMatch(/^entries\/[0-9a-f-]{36}\.png$/);
    expect(second).not.toBe(first);
    expect(stored[0]?.bucket).toBe('aaronism-images');
  });

  it('refuses bytes that only look like an image, and stores nothing', async () => {
    const fake = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    expect(await storePhoto(file(fake, 'x.png'), 'private')).toBeNull();
    expect(await storePhoto(file(Buffer.from('not an image')), 'private')).toBeNull();
    expect(stored).toEqual([]);
  });

  it('refuses an image that declares too many pixels', async () => {
    // A real 1x1 PNG whose header then claims 9000x9000: sharp must refuse it from the header,
    // without decoding (encoding a real 81-megapixel image is too slow for a unit test).
    const huge = await sharp({
      create: { width: 1, height: 1, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    huge.writeUInt32BE(9000, 16);
    huge.writeUInt32BE(9000, 20);
    huge.writeUInt32BE(crc32(huge.subarray(12, 29)), 29);
    expect(await storePhoto(file(huge, 'big.png'), 'private')).toBeNull();
    expect(stored).toEqual([]);
  });

  it('re-encodes animated GIFs, strips comments, XMP and trailing polyglot bytes, and preserves frames', async () => {
    // 20 frames of 100x200 => stacked height 4000 > MAX_SIDE, per-frame height 200 <= MAX_SIDE.
    // Re-encoding must keep all 20 frames without squishing per-frame dimensions.
    const baseGif = await makeAnimatedGif(100, 200, 20);
    const commentPayload = Buffer.from('SECRET_GIF_COMMENT');
    const commentBlock = Buffer.concat([
      Buffer.from([0x21, 0xfe, commentPayload.length]),
      commentPayload,
      Buffer.from([0x00]),
    ]);
    const xmpPayload = Buffer.from('<x:xmpmeta>SECRET_XMP_DATA</x:xmpmeta>');
    const xmpBlock = Buffer.concat([
      Buffer.from([0x21, 0xff, 0x0b]),
      Buffer.from('XMP DataXMP'),
      Buffer.from([xmpPayload.length]),
      xmpPayload,
      Buffer.from([0x00]),
    ]);
    const headerEnd = gifHeaderEnd(baseGif);
    const tainted = Buffer.concat([
      baseGif.subarray(0, headerEnd),
      commentBlock,
      xmpBlock,
      baseGif.subarray(headerEnd),
      Buffer.from('<script>alert(1)</script>POLYGLOT_TAIL'),
    ]);

    expect(tainted.includes('SECRET_GIF_COMMENT')).toBe(true);
    expect(tainted.includes('SECRET_XMP_DATA')).toBe(true);
    expect(tainted.includes('POLYGLOT_TAIL')).toBe(true);

    const path = await storePhoto(file(tainted, 'anim.gif'), 'private');
    expect(path).toMatch(/^private\/[0-9a-f-]{36}\.gif$/);
    const [object] = stored;
    expect(object?.contentType).toBe('image/gif');

    const cleaned = Buffer.from(object!.bytes);
    expect(cleaned.includes('SECRET_GIF_COMMENT')).toBe(false);
    expect(cleaned.includes('SECRET_XMP_DATA')).toBe(false);
    expect(cleaned.includes('POLYGLOT_TAIL')).toBe(false);

    const meta = await sharp(cleaned, { animated: true }).metadata();
    expect(meta.format).toBe('gif');
    expect(meta.pages).toBe(20);
    expect(meta.width).toBe(100);
    expect(meta.pageHeight).toBe(200);
  });

  it('scales down oversized animated GIF frames while preserving animation', async () => {
    const oversized = await makeAnimatedGif(3000, 1000, 2);
    const path = await storePhoto(file(oversized, 'wide.gif'), 'public');
    expect(path).toMatch(/^entries\/[0-9a-f-]{36}\.gif$/);
    const meta = await sharp(stored[0]?.bytes, { animated: true }).metadata();
    expect(meta.pages).toBe(2);
    expect(meta.width).toBe(2400);
    expect(meta.pageHeight).toBe(800);
  });

  it('refuses animated GIFs that exceed the frame limit', async () => {
    const tooManyFrames = await makeAnimatedGif(2, 2, 201);
    expect(await storePhoto(file(tooManyFrames, 'many.gif'), 'private')).toBeNull();
    expect(stored).toEqual([]);
  });

  it('refuses files larger than MAX_IMAGE_BYTES and stores nothing', async () => {
    const oversized = new Uint8Array(MAX_IMAGE_BYTES + 1);
    oversized.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(await storePhoto(file(oversized, 'huge.png'), 'private')).toBeNull();
    expect(stored).toEqual([]);
  });
});
