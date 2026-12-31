/**
 * TopoPress GIS — Streaming Baseline JPEG Encoder & Tiled Strip Raster Exporter
 *
 * Removes browser HTML5 <canvas> dimension (~16k–32k) and RAM (~33 MP) ceilings
 * so users can export georeferenced JPG + JGW imagery all the way up to the
 * ISO/IEC 10918-1 JPEG format specification maximum: 65,535 × 65,535 pixels.
 *
 * Architecture:
 * - StreamingJpegEncoder writes a standard Baseline Sequential 4:2:0 JFIF JPEG
 *   (SOI, APP0, DQT, SOF0, DHT, SOS, entropy-coded MCU rows, EOI) directly into
 *   1 MB Uint8Array chunks using a fast AAN 8×8 FDCT and precomputed RGB→YCbCr
 *   lookup tables. Peak encoder memory is ~2 MB regardless of image dimensions.
 * - exportTiledJpegRaster renders the map in horizontal bands of TILE_W × BAND_H
 *   canvases, encodes each band's 16-pixel MCU rows left-to-right across the full
 *   output width, yields to the UI between strips for live progress & cancellation,
 *   and immediately releases each band's pixel buffers before moving to the next.
 */

import type { BBox, CropPolygonMask, GISLayer } from './types';
import { lonLatToTilePixel, tilePixelToLonLat } from './crs';
import { lonLatToScreen, renderMapScene } from './mapRenderer';
import { tileCache } from './onlineCatalog';

/** Absolute maximum pixel dimension permitted by the JPEG (SOF0 uint16) specification */
export const MAX_JPEG_DIM = 65_535;

/** Natural (row-major) index for each zigzag scan position k = 0..63 */
const ZIGZAG_ORDER = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

/** Standard JPEG Annex K Luminance Quantization Table (natural order) */
const BASE_Y_QT = new Uint8Array([
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]);

/** Standard JPEG Annex K Chrominance Quantization Table (natural order) */
const BASE_UV_QT = new Uint8Array([
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
]);

/** AAN FDCT scale factors: cos(k * pi / 16) * sqrt(2) for k >= 1, 1.0 for k = 0 */
const AASF = new Float64Array([
  1.0,
  1.3870398453221475,
  1.3065629648763766,
  1.1758756024193588,
  1.0,
  0.7856949583871022,
  0.541196100146197,
  0.2758993792829431,
]);

// Standard Annex K Huffman tables
const STD_DC_LUMINANCE_NRCODES = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_LUMINANCE_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_LUMINANCE_NRCODES = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const STD_AC_LUMINANCE_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12,
  0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
  0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16,
  0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39,
  0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
  0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79,
  0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98,
  0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
  0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4,
  0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea,
  0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

const STD_DC_CHROMINANCE_NRCODES = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const STD_DC_CHROMINANCE_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_CHROMINANCE_NRCODES = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const STD_AC_CHROMINANCE_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21,
  0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91,
  0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34,
  0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38,
  0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58,
  0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78,
  0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96,
  0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
  0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2,
  0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9,
  0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

interface HuffmanTable {
  codes: Uint16Array;
  lengths: Uint8Array;
}

function buildHuffmanTable(nrcodes: number[], values: number[]): HuffmanTable {
  const codes = new Uint16Array(256);
  const lengths = new Uint8Array(256);
  let k = 0;
  let code = 0;
  for (let bits = 1; bits <= 16; bits++) {
    for (let j = 0; j < nrcodes[bits]; j++) {
      const sym = values[k++];
      codes[sym] = code;
      lengths[sym] = bits;
      code++;
    }
    code <<= 1;
  }
  return { codes, lengths };
}

// Precomputed global Huffman tables (shared across all encoder instances)
const HT_Y_DC = buildHuffmanTable(STD_DC_LUMINANCE_NRCODES, STD_DC_LUMINANCE_VALUES);
const HT_Y_AC = buildHuffmanTable(STD_AC_LUMINANCE_NRCODES, STD_AC_LUMINANCE_VALUES);
const HT_UV_DC = buildHuffmanTable(STD_DC_CHROMINANCE_NRCODES, STD_DC_CHROMINANCE_VALUES);
const HT_UV_AC = buildHuffmanTable(STD_AC_CHROMINANCE_NRCODES, STD_AC_CHROMINANCE_VALUES);

// Precomputed RGB -> YCbCr fixed-point table (16-bit fractional precision)
// Y  =  0.29900*R + 0.58700*G + 0.11400*B  (0..255)
// Cb = -0.16874*R - 0.33126*G + 0.50000*B  (-128..+127)
// Cr =  0.50000*R - 0.41869*G - 0.08131*B  (-128..+127)
const RGB_YUV_TABLE = new Int32Array(2048);
(() => {
  for (let i = 0; i < 256; i++) {
    RGB_YUV_TABLE[i] = 19595 * i;            // R -> Y
    RGB_YUV_TABLE[i + 256] = 38470 * i;      // G -> Y
    RGB_YUV_TABLE[i + 512] = 7471 * i + 0x8000; // B -> Y (+ rounding)
    RGB_YUV_TABLE[i + 768] = -11059 * i;     // R -> Cb
    RGB_YUV_TABLE[i + 1024] = -21709 * i;    // G -> Cb
    RGB_YUV_TABLE[i + 1280] = 32768 * i + 0x8000; // B -> Cb (also R -> Cr)
    RGB_YUV_TABLE[i + 1536] = -27439 * i;    // G -> Cr
    RGB_YUV_TABLE[i + 1792] = -5329 * i;     // B -> Cr
  }
})();

// Precomputed category & bitcode lookup for signed coefficients [-32767..+32767]
const BIT_OFFSET = 32767;
const CAT_TABLE = new Uint8Array(65535);
const CODE_TABLE = new Uint16Array(65535);
(() => {
  let nrlower = 1;
  let nrupper = 2;
  for (let cat = 1; cat <= 15; cat++) {
    for (let nr = nrlower; nr < nrupper; nr++) {
      CAT_TABLE[BIT_OFFSET + nr] = cat;
      CODE_TABLE[BIT_OFFSET + nr] = nr;
      CAT_TABLE[BIT_OFFSET - nr] = cat;
      CODE_TABLE[BIT_OFFSET - nr] = nrupper - 1 - nr;
    }
    nrlower <<= 1;
    nrupper <<= 1;
  }
})();

export interface HorizontalTileBuffer {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Memory-bounded Baseline Sequential 4:2:0 JPEG encoder supporting up to 65,535 × 65,535 px.
 * Streams compressed bytes into 1 MB chunks as horizontal 16-pixel MCU rows are supplied.
 */
export class StreamingJpegEncoder {
  readonly width: number;
  readonly height: number;
  readonly quality: number;

  private readonly yQuantZZ = new Uint8Array(64);
  private readonly uvQuantZZ = new Uint8Array(64);
  private readonly fdtblY = new Float64Array(64);
  private readonly fdtblUV = new Float64Array(64);

  // Reusable per-MCU scratch buffers (zero GC pressure inside inner loop)
  private readonly yBlock0 = new Float64Array(64);
  private readonly yBlock1 = new Float64Array(64);
  private readonly yBlock2 = new Float64Array(64);
  private readonly yBlock3 = new Float64Array(64);
  private readonly cbBlock = new Float64Array(64);
  private readonly crBlock = new Float64Array(64);
  private readonly duScratch = new Int32Array(64);

  private dcY = 0;
  private dcCb = 0;
  private dcCr = 0;

  // Bit-level entropy writer
  private bitBuf = 0;
  private bitPos = 7;

  // Chunked byte sink (1 MB active buffer)
  private readonly chunkSize = 1024 * 1024;
  private chunk = new Uint8Array(this.chunkSize);
  private chunkOffset = 0;
  private readonly chunks: Uint8Array[] = [];
  private totalBytes = 0;
  private finished = false;

  constructor(width: number, height: number, quality = 90) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new Error(`Invalid JPEG dimensions: ${width}×${height}`);
    }
    if (width > MAX_JPEG_DIM || height > MAX_JPEG_DIM) {
      throw new Error(
        `Dimensions ${width}×${height} exceed the JPEG specification maximum (${MAX_JPEG_DIM}×${MAX_JPEG_DIM}).`
      );
    }
    this.width = width;
    this.height = height;
    this.quality = Math.max(1, Math.min(100, Math.round(quality)));

    this.initQuantTables(this.quality);
    this.writeHeaders();
  }

  private initQuantTables(q: number): void {
    const sf = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
    const yNat = new Uint8Array(64);
    const uvNat = new Uint8Array(64);

    for (let i = 0; i < 64; i++) {
      let ty = Math.floor((BASE_Y_QT[i] * sf + 50) / 100);
      if (ty < 1) ty = 1;
      else if (ty > 255) ty = 255;
      yNat[i] = ty;

      let tuv = Math.floor((BASE_UV_QT[i] * sf + 50) / 100);
      if (tuv < 1) tuv = 1;
      else if (tuv > 255) tuv = 255;
      uvNat[i] = tuv;
    }

    for (let k = 0; k < 64; k++) {
      const nat = ZIGZAG_ORDER[k];
      this.yQuantZZ[k] = yNat[nat];
      this.uvQuantZZ[k] = uvNat[nat];
    }

    let i = 0;
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const scale = 8.0 * AASF[row] * AASF[col];
        this.fdtblY[i] = 1.0 / (yNat[i] * scale);
        this.fdtblUV[i] = 1.0 / (uvNat[i] * scale);
        i++;
      }
    }
  }

  private emitByte(b: number): void {
    if (this.chunkOffset >= this.chunkSize) {
      this.chunks.push(this.chunk);
      this.chunk = new Uint8Array(this.chunkSize);
      this.chunkOffset = 0;
    }
    this.chunk[this.chunkOffset++] = b & 0xff;
    this.totalBytes++;
  }

  private emitWord(w: number): void {
    this.emitByte((w >> 8) & 0xff);
    this.emitByte(w & 0xff);
  }

  private writeHeaders(): void {
    // SOI
    this.emitWord(0xffd8);

    // APP0 (JFIF 1.01, 300 DPI)
    this.emitWord(0xffe0);
    this.emitWord(16);
    this.emitByte(0x4a); // J
    this.emitByte(0x46); // F
    this.emitByte(0x49); // I
    this.emitByte(0x46); // F
    this.emitByte(0x00);
    this.emitByte(1);    // version major
    this.emitByte(1);    // version minor
    this.emitByte(1);    // units = dots per inch
    this.emitWord(300);  // X density
    this.emitWord(300);  // Y density
    this.emitByte(0);    // thumb W
    this.emitByte(0);    // thumb H

    // DQT (tables 0 and 1 combined)
    this.emitWord(0xffdb);
    this.emitWord(132);
    this.emitByte(0x00); // 8-bit, table 0 (Y)
    for (let i = 0; i < 64; i++) this.emitByte(this.yQuantZZ[i]);
    this.emitByte(0x01); // 8-bit, table 1 (CbCr)
    for (let i = 0; i < 64; i++) this.emitByte(this.uvQuantZZ[i]);

    // SOF0 (Baseline DCT, 4:2:0)
    this.emitWord(0xffc0);
    this.emitWord(17);
    this.emitByte(8);
    this.emitWord(this.height);
    this.emitWord(this.width);
    this.emitByte(3);
    // Component 1 (Y): 2x2 sampling, quant table 0
    this.emitByte(1);
    this.emitByte(0x22);
    this.emitByte(0);
    // Component 2 (Cb): 1x1 sampling, quant table 1
    this.emitByte(2);
    this.emitByte(0x11);
    this.emitByte(1);
    // Component 3 (Cr): 1x1 sampling, quant table 1
    this.emitByte(3);
    this.emitByte(0x11);
    this.emitByte(1);

    // DHT (4 standard Huffman tables)
    this.emitWord(0xffc4);
    this.emitWord(0x01a2);
    this.emitDhtSection(0x00, STD_DC_LUMINANCE_NRCODES, STD_DC_LUMINANCE_VALUES);
    this.emitDhtSection(0x10, STD_AC_LUMINANCE_NRCODES, STD_AC_LUMINANCE_VALUES);
    this.emitDhtSection(0x01, STD_DC_CHROMINANCE_NRCODES, STD_DC_CHROMINANCE_VALUES);
    this.emitDhtSection(0x11, STD_AC_CHROMINANCE_NRCODES, STD_AC_CHROMINANCE_VALUES);

    // SOS
    this.emitWord(0xffda);
    this.emitWord(12);
    this.emitByte(3);
    this.emitByte(1);
    this.emitByte(0x00); // Y: DC 0, AC 0
    this.emitByte(2);
    this.emitByte(0x11); // Cb: DC 1, AC 1
    this.emitByte(3);
    this.emitByte(0x11); // Cr: DC 1, AC 1
    this.emitByte(0);    // Ss
    this.emitByte(63);   // Se
    this.emitByte(0);    // AhAl
  }

  private emitDhtSection(tableClassAndId: number, nrcodes: number[], values: number[]): void {
    this.emitByte(tableClassAndId);
    for (let i = 1; i <= 16; i++) this.emitByte(nrcodes[i]);
    for (let i = 0; i < values.length; i++) this.emitByte(values[i]);
  }

  private writeBits(code: number, length: number): void {
    let posval = length - 1;
    while (posval >= 0) {
      if (code & (1 << posval)) {
        this.bitBuf |= 1 << this.bitPos;
      }
      posval--;
      this.bitPos--;
      if (this.bitPos < 0) {
        if (this.bitBuf === 0xff) {
          this.emitByte(0xff);
          this.emitByte(0x00);
        } else {
          this.emitByte(this.bitBuf);
        }
        this.bitPos = 7;
        this.bitBuf = 0;
      }
    }
  }

  /** Fast in-place 2D AAN 8×8 Forward DCT + quantization + Huffman entropy write */
  private processDU(
    data: Float64Array,
    fdtbl: Float64Array,
    prevDC: number,
    htDC: HuffmanTable,
    htAC: HuffmanTable
  ): number {
    // Pass 1: process rows
    let dataOff = 0;
    for (let i = 0; i < 8; i++) {
      const d0 = data[dataOff];
      const d1 = data[dataOff + 1];
      const d2 = data[dataOff + 2];
      const d3 = data[dataOff + 3];
      const d4 = data[dataOff + 4];
      const d5 = data[dataOff + 5];
      const d6 = data[dataOff + 6];
      const d7 = data[dataOff + 7];

      const tmp0 = d0 + d7;
      const tmp7 = d0 - d7;
      const tmp1 = d1 + d6;
      const tmp6 = d1 - d6;
      const tmp2 = d2 + d5;
      const tmp5 = d2 - d5;
      const tmp3 = d3 + d4;
      const tmp4 = d3 - d4;

      // Even part
      const tmp10 = tmp0 + tmp3;
      const tmp13 = tmp0 - tmp3;
      const tmp11 = tmp1 + tmp2;
      const tmp12 = tmp1 - tmp2;

      data[dataOff] = tmp10 + tmp11;
      data[dataOff + 4] = tmp10 - tmp11;

      const z1 = (tmp12 + tmp13) * 0.7071067811865476;
      data[dataOff + 2] = tmp13 + z1;
      data[dataOff + 6] = tmp13 - z1;

      // Odd part
      const o10 = tmp4 + tmp5;
      const o11 = tmp5 + tmp6;
      const o12 = tmp6 + tmp7;

      const z5 = (o10 - o12) * 0.3826834323650898;
      const z2 = 0.541196100146197 * o10 + z5;
      const z4 = 1.3065629648763766 * o12 + z5;
      const z3 = o11 * 0.7071067811865476;

      const z11 = tmp7 + z3;
      const z13 = tmp7 - z3;

      data[dataOff + 5] = z13 + z2;
      data[dataOff + 3] = z13 - z2;
      data[dataOff + 1] = z11 + z4;
      data[dataOff + 7] = z11 - z4;

      dataOff += 8;
    }

    // Pass 2: process columns
    for (let i = 0; i < 8; i++) {
      const d0 = data[i];
      const d1 = data[i + 8];
      const d2 = data[i + 16];
      const d3 = data[i + 24];
      const d4 = data[i + 32];
      const d5 = data[i + 40];
      const d6 = data[i + 48];
      const d7 = data[i + 56];

      const tmp0 = d0 + d7;
      const tmp7 = d0 - d7;
      const tmp1 = d1 + d6;
      const tmp6 = d1 - d6;
      const tmp2 = d2 + d5;
      const tmp5 = d2 - d5;
      const tmp3 = d3 + d4;
      const tmp4 = d3 - d4;

      // Even part
      const tmp10 = tmp0 + tmp3;
      const tmp13 = tmp0 - tmp3;
      const tmp11 = tmp1 + tmp2;
      const tmp12 = tmp1 - tmp2;

      data[i] = tmp10 + tmp11;
      data[i + 32] = tmp10 - tmp11;

      const z1 = (tmp12 + tmp13) * 0.7071067811865476;
      data[i + 16] = tmp13 + z1;
      data[i + 48] = tmp13 - z1;

      // Odd part
      const o10 = tmp4 + tmp5;
      const o11 = tmp5 + tmp6;
      const o12 = tmp6 + tmp7;

      const z5 = (o10 - o12) * 0.3826834323650898;
      const z2 = 0.541196100146197 * o10 + z5;
      const z4 = 1.3065629648763766 * o12 + z5;
      const z3 = o11 * 0.7071067811865476;

      const z11 = tmp7 + z3;
      const z13 = tmp7 - z3;

      data[i + 40] = z13 + z2;
      data[i + 24] = z13 - z2;
      data[i + 8] = z11 + z4;
      data[i + 56] = z11 - z4;
    }

    // Quantize and reorder into zigzag scan order
    const du = this.duScratch;
    for (let k = 0; k < 64; k++) {
      const nat = ZIGZAG_ORDER[k];
      const v = data[nat] * fdtbl[nat];
      du[k] = v > 0 ? Math.floor(v + 0.5) : Math.ceil(v - 0.5);
    }

    // Encode DC difference
    const dc = du[0];
    const diff = dc - prevDC;
    if (diff === 0) {
      this.writeBits(htDC.codes[0], htDC.lengths[0]);
    } else {
      const pos = BIT_OFFSET + diff;
      const cat = CAT_TABLE[pos];
      this.writeBits(htDC.codes[cat], htDC.lengths[cat]);
      this.writeBits(CODE_TABLE[pos], cat);
    }

    // Find last non-zero AC coefficient
    let end0pos = 63;
    while (end0pos > 0 && du[end0pos] === 0) {
      end0pos--;
    }

    if (end0pos === 0) {
      this.writeBits(htAC.codes[0x00], htAC.lengths[0x00]); // EOB
      return dc;
    }

    const zrlCode = htAC.codes[0xf0];
    const zrlLen = htAC.lengths[0xf0];
    let idx = 1;
    while (idx <= end0pos) {
      const startPos = idx;
      while (du[idx] === 0 && idx <= end0pos) {
        idx++;
      }
      let nrzeroes = idx - startPos;
      while (nrzeroes >= 16) {
        this.writeBits(zrlCode, zrlLen);
        nrzeroes -= 16;
      }
      const pos = BIT_OFFSET + du[idx];
      const cat = CAT_TABLE[pos];
      const sym = (nrzeroes << 4) | cat;
      this.writeBits(htAC.codes[sym], htAC.lengths[sym]);
      this.writeBits(CODE_TABLE[pos], cat);
      idx++;
    }

    if (end0pos !== 63) {
      this.writeBits(htAC.codes[0x00], htAC.lengths[0x00]); // EOB
    }

    return dc;
  }

  /**
   * Encode one full-width horizontal band of RGBA tiles whose heights equal `bandHeight`
   * (must be a multiple of 16, except for the final band of the image).
   * Tile widths must be multiples of 16 (except possibly the rightmost tile).
   */
  encodeHorizontalBand(tiles: HorizontalTileBuffer[], bandHeight: number): void {
    if (this.finished) {
      throw new Error('Cannot encode after StreamingJpegEncoder.finish()');
    }
    const y0Arr = this.yBlock0;
    const y1Arr = this.yBlock1;
    const y2Arr = this.yBlock2;
    const y3Arr = this.yBlock3;
    const cbArr = this.cbBlock;
    const crArr = this.crBlock;
    const tbl = RGB_YUV_TABLE;

    const maxRow = bandHeight - 1;
    const mcuRows = Math.ceil(bandHeight / 16);

    for (let mcuRow = 0; mcuRow < mcuRows; mcuRow++) {
      const baseY = mcuRow * 16;

      for (let t = 0; t < tiles.length; t++) {
        const tile = tiles[t];
        const rgba = tile.data;
        const tw = tile.width;
        const maxCol = tw - 1;
        const mcuCols = Math.ceil(tw / 16);

        for (let mcuCol = 0; mcuCol < mcuCols; mcuCol++) {
          const baseX = mcuCol * 16;

          // Fill 4 luminance 8x8 blocks + 2x2-averaged Cb & Cr 8x8 blocks
          let uvIdx = 0;
          for (let cy = 0; cy < 8; cy++) {
            const py0 = baseY + (cy << 1);
            const py1 = py0 + 1;
            const sy0 = py0 <= maxRow ? py0 : maxRow;
            const sy1 = py1 <= maxRow ? py1 : maxRow;
            const rowOff0 = sy0 * tw;
            const rowOff1 = sy1 * tw;

            const isBottomHalf = cy >= 4;
            const localY0 = (cy & 3) << 1;
            const localY1 = localY0 + 1;
            const yLeft = isBottomHalf ? y2Arr : y0Arr;
            const yRight = isBottomHalf ? y3Arr : y1Arr;

            for (let cx = 0; cx < 8; cx++) {
              const px0 = baseX + (cx << 1);
              const px1 = px0 + 1;
              const sx0 = px0 <= maxCol ? px0 : maxCol;
              const sx1 = px1 <= maxCol ? px1 : maxCol;

              const i00 = (rowOff0 + sx0) << 2;
              const i01 = (rowOff0 + sx1) << 2;
              const i10 = (rowOff1 + sx0) << 2;
              const i11 = (rowOff1 + sx1) << 2;

              const r00 = rgba[i00], g00 = rgba[i00 + 1], b00 = rgba[i00 + 2];
              const r01 = rgba[i01], g01 = rgba[i01 + 1], b01 = rgba[i01 + 2];
              const r10 = rgba[i10], g10 = rgba[i10 + 1], b10 = rgba[i10 + 2];
              const r11 = rgba[i11], g11 = rgba[i11 + 1], b11 = rgba[i11 + 2];

              const yTarget = cx < 4 ? yLeft : yRight;
              const lx0 = (cx & 3) << 1;

              yTarget[(localY0 << 3) + lx0] =
                ((tbl[r00] + tbl[g00 + 256] + tbl[b00 + 512]) >> 16) - 128;
              yTarget[(localY0 << 3) + lx0 + 1] =
                ((tbl[r01] + tbl[g01 + 256] + tbl[b01 + 512]) >> 16) - 128;
              yTarget[(localY1 << 3) + lx0] =
                ((tbl[r10] + tbl[g10 + 256] + tbl[b10 + 512]) >> 16) - 128;
              yTarget[(localY1 << 3) + lx0 + 1] =
                ((tbl[r11] + tbl[g11 + 256] + tbl[b11 + 512]) >> 16) - 128;

              // 2x2 box-averaged chroma (Cb & Cr are already centered at 0 for FDCT)
              const rAvg = (r00 + r01 + r10 + r11 + 2) >> 2;
              const gAvg = (g00 + g01 + g10 + g11 + 2) >> 2;
              const bAvg = (b00 + b01 + b10 + b11 + 2) >> 2;

              cbArr[uvIdx] = (tbl[rAvg + 768] + tbl[gAvg + 1024] + tbl[bAvg + 1280]) >> 16;
              crArr[uvIdx] = (tbl[rAvg + 1280] + tbl[gAvg + 1536] + tbl[bAvg + 1792]) >> 16;
              uvIdx++;
            }
          }

          this.dcY = this.processDU(y0Arr, this.fdtblY, this.dcY, HT_Y_DC, HT_Y_AC);
          this.dcY = this.processDU(y1Arr, this.fdtblY, this.dcY, HT_Y_DC, HT_Y_AC);
          this.dcY = this.processDU(y2Arr, this.fdtblY, this.dcY, HT_Y_DC, HT_Y_AC);
          this.dcY = this.processDU(y3Arr, this.fdtblY, this.dcY, HT_Y_DC, HT_Y_AC);
          this.dcCb = this.processDU(cbArr, this.fdtblUV, this.dcCb, HT_UV_DC, HT_UV_AC);
          this.dcCr = this.processDU(crArr, this.fdtblUV, this.dcCr, HT_UV_DC, HT_UV_AC);
        }
      }
    }
  }

  getCompressedBytes(): number {
    return this.totalBytes;
  }

  finish(): Blob {
    if (!this.finished) {
      // Pad remaining bits in bitBuf with 1s to byte boundary
      if (this.bitPos < 7) {
        this.writeBits((1 << (this.bitPos + 1)) - 1, this.bitPos + 1);
      }
      // EOI
      this.emitWord(0xffd9);
      if (this.chunkOffset > 0) {
        this.chunks.push(this.chunk.subarray(0, this.chunkOffset));
        this.chunkOffset = 0;
      }
      this.finished = true;
    }
    return new Blob(this.chunks as BlobPart[], { type: 'image/jpeg' });
  }
}

export interface TiledJpegExportProgress {
  stripsDone: number;
  totalStrips: number;
  tilesDone: number;
  totalTiles: number;
  percent: number;
  compressedBytes: number;
  phase: 'rendering' | 'encoding' | 'finalizing';
}

export interface TiledJpegExportOptions {
  outW: number;
  outH: number;
  exportBBox: BBox;
  layers: GISLayer[];
  crs: string;
  units: 'metric' | 'imperial';
  isDarkTheme: boolean;
  offlineMode: boolean;
  cropMask: CropPolygonMask | null;
  quality?: number;
  signal?: AbortSignal;
  onProgress?: (p: TiledJpegExportProgress) => void;
}

/**
 * Wait concisely for any network/MBTiles tiles requested by a tile render pass.
 * Returns immediately if no online/MBTiles tiles are pending.
 */
async function waitForTilePass(
  renderFn: (onTileLoaded: () => void) => void,
  hasAsyncTileLayers: boolean,
  signal?: AbortSignal
): Promise<void> {
  if (!hasAsyncTileLayers) {
    renderFn(() => {});
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    let idleTimer: number | null = null;
    let pollTimer: number | null = null;
    let maxTimer: number | null = null;
    let sawLoadEvent = false;

    const cleanup = () => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (maxTimer !== null) window.clearTimeout(maxTimer);
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onAbort = () => finish();
    signal?.addEventListener('abort', onAbort, { once: true });

    const bumpIdle = () => {
      sawLoadEvent = true;
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      if (tileCache.getLoadingCount() === 0) {
        idleTimer = window.setTimeout(finish, 40);
      } else {
        idleTimer = window.setTimeout(finish, 320);
      }
    };

    renderFn(bumpIdle);

    // If nothing is currently loading over the network, finish rapidly
    if (tileCache.getLoadingCount() === 0) {
      idleTimer = window.setTimeout(finish, sawLoadEvent ? 40 : 25);
    } else {
      pollTimer = window.setInterval(() => {
        if (tileCache.getLoadingCount() === 0) {
          finish();
        }
      }, 60);
      maxTimer = window.setTimeout(finish, 3000);
    }
  });
}

/**
 * Render and stream-encode a georeferenced JPEG of ANY size up to 65,535 × 65,535 px
 * using tiled horizontal strips so browser canvas & memory limits are never exceeded.
 */
export async function exportTiledJpegRaster(opts: TiledJpegExportOptions): Promise<Blob> {
  const {
    outW,
    outH,
    exportBBox,
    layers,
    crs,
    units,
    isDarkTheme,
    offlineMode,
    cropMask,
    quality = 90,
    signal,
    onProgress,
  } = opts;

  if (outW > MAX_JPEG_DIM || outH > MAX_JPEG_DIM) {
    throw new Error(
      `Requested ${outW.toLocaleString()}×${outH.toLocaleString()} px exceeds the JPEG maximum of ${MAX_JPEG_DIM.toLocaleString()}×${MAX_JPEG_DIM.toLocaleString()} px.`
    );
  }

  // Pick tile & band sizes (both multiples of 16) that cap per-band RAM at <= 32 MB even at 65,535 px wide
  const TILE_W = 2048;
  const BAND_H = outW > 16_384 ? 128 : 256;

  const numCols = Math.ceil(outW / TILE_W);
  const numStrips = Math.ceil(outH / BAND_H);
  const totalTiles = numCols * numStrips;

  // Web Mercator zoom-0 coordinates of exportBBox
  const nw0 = lonLatToTilePixel(exportBBox.minLon, exportBBox.maxLat, 0);
  const se0 = lonLatToTilePixel(exportBBox.maxLon, exportBBox.minLat, 0);
  const mercSpanX = Math.max(1e-9, se0.x - nw0.x);
  const mercSpanY = Math.max(1e-9, se0.y - nw0.y);

  // Continuous zoom matching exact requested horizontal pixel count across exportBBox
  const exportZoom = Math.max(2, Math.log2(outW / mercSpanX));
  const zoomScale = Math.pow(2, exportZoom);
  const originMercX = nw0.x * zoomScale;
  const originMercY = nw0.y * zoomScale;
  const isoTotalH = mercSpanY * zoomScale;
  const yScale = isoTotalH / outH;
  const needsVerticalResample = Math.abs(yScale - 1) > 1e-4;

  const hasAsyncTileLayers =
    !offlineMode &&
    layers.some(
      (l) =>
        l.visible &&
        l.opacity > 0 &&
        (l.kind === 'xyz' || l.kind === 'wms' || l.kind === 'wmts' || Boolean(l.mbtiles))
    );

  // Reusable tile canvases (tiny constant RAM footprint)
  const renderCanvas = document.createElement('canvas');
  const resampleCanvas = document.createElement('canvas');

  const encoder = new StreamingJpegEncoder(outW, outH, quality);
  let tilesDone = 0;

  onProgress?.({
    stripsDone: 0,
    totalStrips: numStrips,
    tilesDone: 0,
    totalTiles,
    percent: 0,
    compressedBytes: encoder.getCompressedBytes(),
    phase: 'rendering',
  });

  for (let stripIdx = 0; stripIdx < numStrips; stripIdx++) {
    if (signal?.aborted) {
      throw new Error('Export cancelled.');
    }

    const bandY = stripIdx * BAND_H;
    const bandH = Math.min(BAND_H, outH - bandY);
    const bandTiles: HorizontalTileBuffer[] = [];

    const mercY0 = originMercY + bandY * yScale;
    const mercY1 = originMercY + (bandY + bandH) * yScale;
    const exactMercH = Math.max(1e-6, mercY1 - mercY0);
    // Keep isotropic tile render height exact when yScale === 1, or padded by +2px for seamless subpixel resampling
    const renderTileH = needsVerticalResample
      ? Math.max(2, Math.min(8192, Math.ceil(exactMercH) + 2))
      : bandH;

    for (let colIdx = 0; colIdx < numCols; colIdx++) {
      if (signal?.aborted) {
        throw new Error('Export cancelled.');
      }

      const tx = colIdx * TILE_W;
      const tileW = Math.min(TILE_W, outW - tx);

      const mercX0 = originMercX + tx;
      const mercX1 = mercX0 + tileW;
      const tileCenter = tilePixelToLonLat(
        (mercX0 + mercX1) / 2,
        (mercY0 + mercY1) / 2,
        exportZoom
      );
      const tileVp = {
        center: tileCenter,
        zoom: exportZoom,
        width: tileW,
        height: renderTileH,
      };

      if (renderCanvas.width !== tileW || renderCanvas.height !== renderTileH) {
        renderCanvas.width = tileW;
        renderCanvas.height = renderTileH;
      }
      const rCtx = renderCanvas.getContext('2d', { willReadFrequently: true });
      if (!rCtx) {
        throw new Error('Unable to allocate 2D canvas context for tile rendering.');
      }

      const drawTileScene = (onTileLoaded?: () => void) => {
        rCtx.clearRect(0, 0, tileW, renderTileH);
        if (cropMask) {
          rCtx.fillStyle = '#ffffff';
          rCtx.fillRect(0, 0, tileW, renderTileH);
          rCtx.save();
          rCtx.beginPath();
          for (const poly of cropMask.polygons) {
            for (const ring of poly) {
              if (ring.length < 3) continue;
              ring.forEach((pt, idx) => {
                const [sx, sy] = lonLatToScreen(pt, tileVp);
                if (idx === 0) rCtx.moveTo(sx, sy);
                else rCtx.lineTo(sx, sy);
              });
              rCtx.closePath();
            }
          }
          rCtx.clip('evenodd');
          renderMapScene(rCtx, {
            layers,
            vp: tileVp,
            crs,
            units,
            isDarkTheme,
            offlineMode,
            showGraticule: false,
            showScaleBar: false,
            showNorthArrow: false,
            onTileLoaded,
          });
          rCtx.restore();
        } else {
          renderMapScene(rCtx, {
            layers,
            vp: tileVp,
            crs,
            units,
            isDarkTheme,
            offlineMode,
            showGraticule: false,
            showScaleBar: false,
            showNorthArrow: false,
            onTileLoaded,
          });
        }
      };

      // Prime tiles & wait briefly if online tiles are still fetching
      await waitForTilePass((cb) => drawTileScene(cb), hasAsyncTileLayers, signal);
      if (signal?.aborted) {
        throw new Error('Export cancelled.');
      }
      // Crisp final render pass with all fetched tiles loaded
      if (hasAsyncTileLayers) {
        drawTileScene();
      }

      let pixelData: Uint8ClampedArray;
      if (!needsVerticalResample) {
        pixelData = rCtx.getImageData(0, 0, tileW, bandH).data;
      } else {
        if (resampleCanvas.width !== tileW || resampleCanvas.height !== bandH) {
          resampleCanvas.width = tileW;
          resampleCanvas.height = bandH;
        }
        const sCtx = resampleCanvas.getContext('2d', { willReadFrequently: true });
        if (!sCtx) {
          throw new Error('Unable to allocate 2D resampling canvas context.');
        }
        sCtx.clearRect(0, 0, tileW, bandH);
        sCtx.imageSmoothingEnabled = true;
        sCtx.imageSmoothingQuality = 'high';
        const srcY = Math.max(0, (renderTileH - exactMercH) / 2);
        const srcH = Math.min(renderTileH - srcY, exactMercH);
        sCtx.drawImage(renderCanvas, 0, srcY, tileW, srcH, 0, 0, tileW, bandH);
        pixelData = sCtx.getImageData(0, 0, tileW, bandH).data;
      }

      bandTiles.push({ data: pixelData, width: tileW, height: bandH });
      tilesDone++;

      onProgress?.({
        stripsDone: stripIdx,
        totalStrips: numStrips,
        tilesDone,
        totalTiles,
        percent: Math.min(99, Math.round((tilesDone / Math.max(1, totalTiles)) * 96)),
        compressedBytes: encoder.getCompressedBytes(),
        phase: 'rendering',
      });

      // Yield occasionally during wide bands so Cancel stays responsive
      if (numCols > 2 && colIdx % 2 === 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    onProgress?.({
      stripsDone: stripIdx,
      totalStrips: numStrips,
      tilesDone,
      totalTiles,
      percent: Math.min(99, Math.round(((stripIdx + 0.85) / numStrips) * 98)),
      compressedBytes: encoder.getCompressedBytes(),
      phase: 'encoding',
    });

    // Encode all 16px MCU rows in this band directly into the compressed JPEG stream
    encoder.encodeHorizontalBand(bandTiles, bandH);
    bandTiles.length = 0; // Release band pixel buffers immediately

    onProgress?.({
      stripsDone: stripIdx + 1,
      totalStrips: numStrips,
      tilesDone,
      totalTiles,
      percent: Math.min(99, Math.round(((stripIdx + 1) / numStrips) * 98)),
      compressedBytes: encoder.getCompressedBytes(),
      phase: 'encoding',
    });

    // Yield to browser event loop between strips
    await new Promise((r) => setTimeout(r, 0));
  }

  onProgress?.({
    stripsDone: numStrips,
    totalStrips: numStrips,
    tilesDone: totalTiles,
    totalTiles,
    percent: 99,
    compressedBytes: encoder.getCompressedBytes(),
    phase: 'finalizing',
  });

  return encoder.finish();
}
