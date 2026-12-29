import type { Rgba } from "./png.js";

/**
 * The EXIF orientation of a JPEG, 1–8 (1: upright, also when there is none). Affinity's
 * scripts load the pixels as stored, so a phone's portrait would lie on its side.
 */
export function jpegOrientation(file: Buffer): number {
  if (file.length < 4 || file.readUInt16BE(0) !== 0xffd8) return 1;
  for (let at = 2; at + 4 <= file.length; ) {
    const marker = file.readUInt16BE(at);
    if (marker >> 8 !== 0xff || marker === 0xffda) return 1;
    const size = file.readUInt16BE(at + 2);
    if (marker === 0xffe1 && file.toString("latin1", at + 4, at + 10) === "Exif\0\0") {
      const tiff = file.subarray(at + 10, at + 2 + size);
      if (tiff.length < 8) return 1;
      const little = tiff.toString("latin1", 0, 2) === "II";
      const u16 = (i: number) => (little ? tiff.readUInt16LE(i) : tiff.readUInt16BE(i));
      const ifd = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
      if (ifd + 2 > tiff.length) return 1;
      const entries = u16(ifd);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > tiff.length) return 1;
        if (u16(entry) !== 0x0112) continue;
        const value = u16(entry + 8);
        return value >= 1 && value <= 8 ? value : 1;
      }
    }
    at += 2 + size;
  }
  return 1;
}

/**
 * Stored → upright, both in 0–1 across the image: u' = a·u + b·v + c, v' = d·u + e·v + f.
 * Orientations 5–8 swap width and height.
 */
export const UPRIGHT: Record<number, [number, number, number, number, number, number]> = {
  1: [1, 0, 0, 0, 1, 0],
  2: [-1, 0, 1, 0, 1, 0],
  3: [-1, 0, 1, 0, -1, 1],
  4: [1, 0, 0, 0, -1, 1],
  5: [0, 1, 0, 1, 0, 0],
  6: [0, -1, 1, 1, 0, 0],
  7: [0, -1, 1, -1, 0, 1],
  8: [0, 1, 0, -1, 0, 1],
};

/** Turns decoded pixels upright. */
export function uprightPixels(image: Rgba, orientation: number): Rgba {
  const m = UPRIGHT[orientation];
  if (!m || orientation === 1) return image;
  const [a, b, c, d, e, f] = m;
  const swap = orientation >= 5;
  const width = swap ? image.height : image.width;
  const height = swap ? image.width : image.height;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const u = (x + 0.5) / image.width;
      const v = (y + 0.5) / image.height;
      const X = Math.floor((a * u + b * v + c) * width);
      const Y = Math.floor((d * u + e * v + f) * height);
      const from = (y * image.width + x) * 4;
      image.data.copy(data, (Y * width + X) * 4, from, from + 4);
    }
  return { width, height, data };
}
