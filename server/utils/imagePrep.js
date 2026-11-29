/**
 * Validates an uploaded image with Sharp and prepares a clean copy for Gemini Vision.
 * Sharp is used ONLY for safety and size: it decodes the real bytes (so names and client MIME types
 * are never trusted), applies the EXIF rotation, drops metadata (such as GPS location), and caps the
 * size. The picture stays in colour. The only other change is an automatic contrast stretch for dim,
 * hazy or low-contrast photos (common with phone photos taken in poor light); sharp, high-contrast
 * pictures such as a clean downloaded label are left exactly as they are. There is no OCR step.
 * Nothing is written to disk.
 */
export const IMAGE_LIMITS = Object.freeze({
  maxInputPixels: 25_000_000, // about 5000 x 5000: bounds memory and blocks decompression bombs
  maxEdge: 2048, // longest side sent to Gemini (never enlarged)
  jpegQuality: 90,
  // Average spread (standard deviation, 0-255) of the colour channels below which a photo counts as
  // dim or low-contrast and is stretched. Clean label images and well-lit photos are well above it.
  lowContrastStdev: 35,
  statsEdge: 256, // the check looks at a small copy of the picture, which is fast and cheap on memory
});

const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);

export class ImageError extends Error {
  /** @param {'INVALID_IMAGE'|'UNSUPPORTED_FILE_TYPE'|'IMAGE_DIMENSIONS_TOO_LARGE'} code */
  constructor(code, message) {
    super(message);
    this.name = 'ImageError';
    this.code = code;
  }
}

let sharpPromise = null;
async function loadSharp() {
  sharpPromise ??= import('sharp').then((module) => {
    const sharp = module.default;
    sharp.cache(false);
    sharp.concurrency(1);
    return sharp;
  });
  return sharpPromise;
}

const tooLarge = () => new ImageError('IMAGE_DIMENSIONS_TOO_LARGE', 'This image has too many pixels. Use a smaller photo.');
const damaged = () => new ImageError('INVALID_IMAGE', 'This image could not be read. It may be damaged.');

/**
 * True when the picture is dim or low-contrast. Measured on a small, upright, flattened copy. If the
 * measurement itself fails the picture is simply left as it is (the main conversion reports real errors).
 */
async function isLowContrast(sharp, buffer, input) {
  try {
    const { channels } = await sharp(buffer, input)
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({ width: IMAGE_LIMITS.statsEdge, height: IMAGE_LIMITS.statsEdge, fit: 'inside', withoutEnlargement: true })
      .stats();
    const colour = channels.slice(0, 3);
    const spread = colour.reduce((sum, channel) => sum + channel.stdev, 0) / colour.length;
    return spread < IMAGE_LIMITS.lowContrastStdev;
  } catch {
    return false;
  }
}

/** @returns {Promise<{ buffer: Buffer, mimeType: string, width: number, height: number, enhanced: boolean }>} */
export async function prepareImage(buffer, { sharpLoader = loadSharp } = {}) {
  const sharp = await sharpLoader();
  const input = { failOn: 'error', limitInputPixels: IMAGE_LIMITS.maxInputPixels, animated: false };
  let meta;
  try {
    meta = await sharp(buffer, input).metadata();
  } catch (err) {
    throw /pixel limit/i.test(String(err?.message)) ? tooLarge() : damaged();
  }
  if (!ALLOWED_FORMATS.has(meta.format)) throw new ImageError('UNSUPPORTED_FILE_TYPE', 'This file is not a JPG, PNG or WebP image.');
  if (!meta.width || !meta.height) throw damaged();
  if (meta.width * meta.height > IMAGE_LIMITS.maxInputPixels) throw tooLarge();
  try {
    const enhance = await isLowContrast(sharp, buffer, input);
    let pipeline = sharp(buffer, input)
      .rotate() // apply the EXIF orientation, then drop the tag
      .flatten({ background: '#ffffff' })
      .resize({ width: IMAGE_LIMITS.maxEdge, height: IMAGE_LIMITS.maxEdge, fit: 'inside', withoutEnlargement: true });
    // Dim or hazy photo: stretch the brightness range (colour is kept) so faint print stands out.
    if (enhance) pipeline = pipeline.normalise({ lower: 1, upper: 99 });
    const { data, info } = await pipeline.jpeg({ quality: IMAGE_LIMITS.jpegQuality }).toBuffer({ resolveWithObject: true });
    return { buffer: data, mimeType: 'image/jpeg', width: info.width, height: info.height, enhanced: enhance };
  } catch (err) {
    throw /pixel limit/i.test(String(err?.message)) ? tooLarge() : damaged();
  }
}
