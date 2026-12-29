import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { cropRgba, decodePng, encodePng } from "./png.js";

const rgba = (width: number, height: number) => {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([i % 256, (i * 7) % 256, (i * 13) % 256, 200], i * 4);
  return { width, height, data };
};

describe("png", () => {
  it("round-trips RGBA and crops", () => {
    const image = rgba(5, 4);
    const back = decodePng(encodePng(image));
    expect(back).toEqual(image);
    const crop = cropRgba(back, 1, 2, 3, 2);
    expect([crop.width, crop.height]).toEqual([3, 2]);
    expect([...crop.data.subarray(0, 4)]).toEqual([...image.data.subarray((2 * 5 + 1) * 4, (2 * 5 + 2) * 4)]);
  });

  it("decodes RGB with every filter type", () => {
    // 2×5 RGB, one row per filter (0 none, 1 sub, 2 up, 3 average, 4 paeth), all bytes stored raw
    const width = 2;
    const raw = Buffer.concat([0, 1, 2, 3, 4].map((filter) => Buffer.from([filter, 10, 20, 30, 40, 50, 60])));
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(5, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const encoded = encodePng({ width: 1, height: 1, data: Buffer.alloc(4) });
    // swap in our IHDR and IDAT: rebuild through the same chunk layout
    const chunk = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, "latin1");
      return Buffer.concat([head, body, Buffer.alloc(4)]);
    };
    const png = Buffer.concat([
      encoded.subarray(0, 8),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    const { data } = decodePng(png);
    const px = (x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
    expect(px(0, 0)).toEqual([10, 20, 30, 255]);
    expect(px(1, 0)).toEqual([40, 50, 60, 255]);
    // sub: second pixel adds the first
    expect(px(1, 1)).toEqual([50, 70, 90, 255]);
    // up: adds the row above
    expect(px(0, 2)).toEqual([20, 40, 60, 255]);
    // average of left (0) and up (20,40,60) for the first pixel
    expect(px(0, 3)).toEqual([20, 40, 60, 255]);
    // paeth, first pixel: left and up-left are 0, so up
    expect(px(0, 4)).toEqual([30, 60, 90, 255]);
  });

  it("refuses what it cannot read", () => {
    expect(() => decodePng(Buffer.from("nope"))).toThrow("Not a PNG");
  });
});
