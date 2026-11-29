import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { IMAGE_LIMITS, prepareImage } from '../utils/imagePrep.js';

/**
 * Synthetic stand-ins for the photos that used to be slow or unreadable. They are drawn here, not
 * taken from real phones: they prove how the preparation step treats each situation, not how well
 * Gemini reads a real label.
 */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="660" height="400"><rect width="660" height="400" fill="#fff"/>
<rect x="8" y="8" width="644" height="384" fill="none" stroke="#000" stroke-width="4"/>
<text x="30" y="60" font-size="30" font-weight="bold" font-family="DejaVu Sans, Arial, sans-serif">Nutrition Information</text>
${Array.from({ length: 6 }, (_, i) => `<text x="30" y="${110 + i * 46}" font-size="26" font-family="DejaVu Sans, Arial, sans-serif">Row ${i + 1}</text><text x="400" y="${110 + i * 46}" font-size="26" font-family="DejaVu Sans, Arial, sans-serif">${(i + 1) * 3.7} g</text>`).join('')}
</svg>`;
const label = () => sharp(Buffer.from(SVG)).png().toBuffer();

/** A big, busy, warm-toned phone-style picture with a tilted label somewhere in the middle. */
async function clutteredPhoto({ width = 4000, height = 3000, tilt = 14 } = {}) {
  const noise = await sharp({ create: { width, height, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 38 } } }).png().toBuffer();
  const background = await sharp({ create: { width, height, channels: 3, background: { r: 120, g: 92, b: 70 } } })
    .composite([{ input: noise, blend: 'overlay' }])
    .png()
    .toBuffer();
  const tilted = await sharp(await label()).resize({ width: Math.round(width * 0.375) }).rotate(tilt, { background: '#e8e0d0' }).png().toBuffer();
  return sharp(background).composite([{ input: tilted, left: Math.round(width * 0.31), top: Math.round(height * 0.3) }]).blur(0.8).jpeg({ quality: 92 }).toBuffer();
}
const spread = async (buffer) => {
  const { channels } = await sharp(buffer).stats();
  return channels.slice(0, 3).reduce((sum, c) => sum + c.stdev, 0) / 3;
};

describe('prepareImage with real-life style photos', () => {
  it('shrinks a phone-sized cluttered photo to the size limit and keeps its proportions', async () => {
    const photo = await clutteredPhoto();
    const out = await prepareImage(photo);
    assert.equal(out.mimeType, 'image/jpeg');
    assert.equal(Math.max(out.width, out.height), IMAGE_LIMITS.maxEdge);
    assert.ok(Math.abs(out.width / out.height - 4000 / 3000) < 0.01, 'same aspect ratio, nothing cropped');
    assert.ok(out.buffer.length < photo.length / 2, `smaller than the original (${out.buffer.length} vs ${photo.length})`);
    assert.ok(out.buffer.length < 1.5 * 1024 * 1024, 'a modest payload to send on');
  });

  it('keeps a tilted label tilted: it is not rotated, cropped or flattened away (the model reads it as shot)', async () => {
    const out = await prepareImage(await clutteredPhoto({ tilt: 22 }));
    const meta = await sharp(out.buffer).metadata();
    assert.deepEqual([meta.width, meta.height], [out.width, out.height]);
    assert.equal(meta.exif, undefined);
  });

  it('turns a portrait phone photo stored sideways (EXIF orientation 6) upright', async () => {
    const stored = await sharp(await clutteredPhoto({ width: 2400, height: 1800 })).rotate(270).jpeg({ quality: 90 }).withMetadata({ orientation: 6 }).toBuffer();
    const out = await prepareImage(stored);
    // stored as 1800 x 2400 pixels but displayed as 2400 x 1800: upright it is landscape, then fitted to 2048.
    assert.deepEqual([out.width, out.height], [2048, 1536]);
    assert.equal((await sharp(out.buffer).metadata()).orientation, undefined);
  });

  it('handles other aspect ratios (tall, wide, square) without distortion or enlargement', async () => {
    for (const [w, h] of [[900, 2600], [3000, 800], [1200, 1200], [640, 480]]) {
      const input = await sharp({ create: { width: w, height: h, channels: 3, background: '#ccc' } }).jpeg().toBuffer();
      const out = await prepareImage(input);
      assert.ok(Math.abs(out.width / out.height - w / h) < 0.02, `${w}x${h}`);
      assert.ok(Math.max(out.width, out.height) <= Math.max(w, h), 'never enlarged');
      assert.ok(Math.max(out.width, out.height) <= IMAGE_LIMITS.maxEdge);
    }
  });

  it('converts JPEG, PNG and WebP versions of the same photo alike', async () => {
    const base = await sharp(await clutteredPhoto({ width: 1600, height: 1200 })).png().toBuffer();
    for (const format of ['jpeg', 'png', 'webp']) {
      const out = await prepareImage(await sharp(base)[format]().toBuffer());
      assert.equal(out.mimeType, 'image/jpeg');
      assert.deepEqual([out.width, out.height], [1600, 1200]);
    }
  });

  it('flattens a transparent PNG onto white so the label text is not lost on black', async () => {
    const withAlpha = await sharp(await label()).ensureAlpha().png().toBuffer();
    const out = await prepareImage(withAlpha);
    const { channels } = await sharp(out.buffer).stats();
    assert.ok(channels[0].mean > 200, 'mostly white background');
  });
});

describe('dim and low-contrast photos', () => {
  it('stretches a dim, hazy photo so faint print stands out, and says it did', async () => {
    const dim = await sharp(await clutteredPhoto({ width: 2400, height: 1800 })).linear(0.35, 25).jpeg({ quality: 92 }).toBuffer();
    const before = await spread(dim);
    const out = await prepareImage(dim);
    assert.ok(before < IMAGE_LIMITS.lowContrastStdev, `the test image is really low-contrast (${before.toFixed(1)})`);
    assert.equal(out.enhanced, true);
    assert.ok((await spread(out.buffer)) > before * 1.5, 'clearly more contrast than before');
  });

  it('leaves a clean, high-contrast label image and a well-lit photo exactly as they are (no stretch)', async () => {
    const clean = await prepareImage(await label());
    assert.equal(clean.enhanced, false);
    const wellLit = await prepareImage(await clutteredPhoto({ width: 2400, height: 1800 }));
    assert.equal(wellLit.enhanced, false);
  });

  it('keeps colour (three channels) after the stretch', async () => {
    const dim = await sharp(await clutteredPhoto({ width: 1600, height: 1200 })).linear(0.35, 25).jpeg().toBuffer();
    const out = await prepareImage(dim);
    assert.equal(out.enhanced, true);
    assert.equal((await sharp(out.buffer).metadata()).channels, 3);
  });

  it('does not fail on a completely flat image', async () => {
    const flat = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#808080' } }).png().toBuffer();
    const out = await prepareImage(flat);
    assert.deepEqual([out.width, out.height], [300, 200]);
  });
});
