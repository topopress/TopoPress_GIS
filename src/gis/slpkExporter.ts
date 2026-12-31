import JSZip from 'jszip';
import type { GISLayer, LonLat, ProfilePoint, TerrainShaderMode } from './types';
import {
  computeGridDerivatives,
  sampleGridElevationM,
  type ElevationGrid,
} from './elevation';
import {
  extractFeatureElevationM,
  resolveFeatureStrokeColor,
  type VectorElevationMode,
} from './terrainTexture';

export interface SlpkExportOptions {
  layerName: string;
  demGrid: ElevationGrid;
  overlayCanvas: HTMLCanvasElement | null;
  shaderMode: TerrainShaderMode;
  isDarkTheme: boolean;
  /** Vertical exaggeration factor (1.0 = true real-world elevation; >1 = exaggerated relative to minM) */
  verticalExaggeration: number;
  includePlinth: boolean;
  includeVectors: boolean;
  vectorLayers: GISLayer[];
  vectorElevModes: Record<string, VectorElevationMode>;
  profileLine: [LonLat, LonLat] | null;
  profilePoints: ProfilePoint[];
  onProgress?: (stage: string, pct: number) => void;
}

export interface SlpkExportSummary {
  blob: Blob;
  filename: string;
  terrainTriangles: number;
  overlayTriangles: number;
  vectorFeatureCount: number;
  textureWidth: number;
  textureHeight: number;
  sizeBytes: number;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

type RgbaTuple = [number, number, number, number];

/** Dynamic builder for non-indexed triangle meshes in real-world WGS84/ENU coordinates */
class SlpkMeshBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private uvs: number[] = [];
  private colors: number[] = [];
  private featureRanges: Array<{ id: number; startFace: number; endFace: number }> = [];
  private currentFeatureStartFace = 0;
  private nextFeatureId = 1;

  readonly hasUv: boolean;

  // Geographic bounding box of all vertices added
  minLon = Infinity;
  maxLon = -Infinity;
  minLat = Infinity;
  maxLat = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;

  constructor(hasUv: boolean) {
    this.hasUv = hasUv;
  }

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  get faceCount(): number {
    return this.positions.length / 9;
  }

  beginFeature(): void {
    this.currentFeatureStartFace = this.faceCount;
  }

  endFeature(): void {
    const endFace = this.faceCount - 1;
    if (endFace >= this.currentFeatureStartFace) {
      this.featureRanges.push({
        id: this.nextFeatureId++,
        startFace: this.currentFeatureStartFace,
        endFace,
      });
    }
  }

  /** Add a single triangle with geographic [lon, lat, elevM] vertices and ENU unit normals */
  addTriangle(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    na: Vec3,
    nb: Vec3,
    nc: Vec3,
    color: RgbaTuple,
    uva?: [number, number],
    uvb?: [number, number],
    uvc?: [number, number]
  ): void {
    this.pushVertex(a, na, color, uva);
    this.pushVertex(b, nb, color, uvb);
    this.pushVertex(c, nc, color, uvc);
  }

  /** Add a flat-shaded triangle, automatically computing its ENU unit normal */
  addFlatTriangle(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    color: RgbaTuple,
    metersPerDegLon: number,
    metersPerDegLat: number
  ): void {
    const ux = (b.x - a.x) * metersPerDegLon;
    const uy = (b.y - a.y) * metersPerDegLat;
    const uz = b.z - a.z;
    const vx = (c.x - a.x) * metersPerDegLon;
    const vy = (c.y - a.y) * metersPerDegLat;
    const vz = c.z - a.z;

    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }
    const n: Vec3 = { x: nx, y: ny, z: nz };
    this.addTriangle(a, b, c, n, n, n, color);
  }

  /** Add a quad (a, b, c, d in CCW order) as two flat-shaded triangles */
  addFlatQuad(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    color: RgbaTuple,
    metersPerDegLon: number,
    metersPerDegLat: number
  ): void {
    this.addFlatTriangle(a, b, c, color, metersPerDegLon, metersPerDegLat);
    this.addFlatTriangle(a, c, d, color, metersPerDegLon, metersPerDegLat);
  }

  private pushVertex(p: Vec3, n: Vec3, color: RgbaTuple, uv?: [number, number]): void {
    if (p.x < this.minLon) this.minLon = p.x;
    if (p.x > this.maxLon) this.maxLon = p.x;
    if (p.y < this.minLat) this.minLat = p.y;
    if (p.y > this.maxLat) this.maxLat = p.y;
    if (p.z < this.minZ) this.minZ = p.z;
    if (p.z > this.maxZ) this.maxZ = p.z;

    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    if (this.hasUv) {
      this.uvs.push(uv ? uv[0] : 0, uv ? uv[1] : 0);
    }
    this.colors.push(color[0], color[1], color[2], color[3]);
  }

  /** Compute I3S OBB and MBS in WGS84 (center: [lon, lat, zM], halfSize/radius in meters) */
  computeBounds(): {
    center: [number, number, number];
    halfSize: [number, number, number];
    mbs: [number, number, number, number];
  } {
    const cLon = (this.minLon + this.maxLon) / 2;
    const cLat = (this.minLat + this.maxLat) / 2;
    const cZ = (this.minZ + this.maxZ) / 2;
    const metersPerDegLat = 110975;
    const metersPerDegLon = Math.max(1000, 111320 * Math.cos((cLat * Math.PI) / 180));

    const hx = Math.max(0.5, ((this.maxLon - this.minLon) * metersPerDegLon) / 2);
    const hy = Math.max(0.5, ((this.maxLat - this.minLat) * metersPerDegLat) / 2);
    const hz = Math.max(0.5, (this.maxZ - this.minZ) / 2);
    const radius = Math.hypot(hx, hy, hz);

    return {
      center: [cLon, cLat, cZ],
      halfSize: [hx, hy, hz],
      mbs: [cLon, cLat, cZ, radius],
    };
  }

  /** Serialize into an Esri I3S 1.7/1.8 little-endian PerAttributeArray binary buffer (.bin) */
  toI3sBinary(center: [number, number, number]): ArrayBuffer {
    const vCount = this.vertexCount;
    const ranges =
      this.featureRanges.length > 0
        ? this.featureRanges
        : [{ id: 1, startFace: 0, endFace: Math.max(0, this.faceCount - 1) }];
    const fCount = ranges.length;

    // Header: vertexCount (UInt32) + featureCount (UInt32) = 8 bytes
    const posBytes = vCount * 3 * 4;
    const normBytes = vCount * 3 * 4;
    const uvBytes = this.hasUv ? vCount * 2 * 4 : 0;
    const colorBytes = vCount * 4;
    const fidBytes = fCount * 8; // UInt64 per feature
    const faceRangeBytes = fCount * 2 * 4; // 2 × UInt32 per feature

    const totalBytes = 8 + posBytes + normBytes + uvBytes + colorBytes + fidBytes + faceRangeBytes;
    const buffer = new ArrayBuffer(totalBytes);
    const view = new DataView(buffer);
    let offset = 0;

    // Header
    view.setUint32(offset, vCount, true);
    offset += 4;
    view.setUint32(offset, fCount, true);
    offset += 4;

    // 1. Position (Float32 × 3) relative to node OBB/MBS center [dLon, dLat, dZ_m]
    const [cLon, cLat, cZ] = center;
    for (let i = 0; i < vCount; i++) {
      const idx = i * 3;
      view.setFloat32(offset, this.positions[idx] - cLon, true);
      offset += 4;
      view.setFloat32(offset, this.positions[idx + 1] - cLat, true);
      offset += 4;
      view.setFloat32(offset, this.positions[idx + 2] - cZ, true);
      offset += 4;
    }

    // 2. Normal (Float32 × 3) in East-North-Up
    for (let i = 0; i < vCount; i++) {
      const idx = i * 3;
      view.setFloat32(offset, this.normals[idx], true);
      offset += 4;
      view.setFloat32(offset, this.normals[idx + 1], true);
      offset += 4;
      view.setFloat32(offset, this.normals[idx + 2], true);
      offset += 4;
    }

    // 3. UV0 (Float32 × 2) if textured
    if (this.hasUv) {
      for (let i = 0; i < vCount; i++) {
        const idx = i * 2;
        view.setFloat32(offset, this.uvs[idx], true);
        offset += 4;
        view.setFloat32(offset, this.uvs[idx + 1], true);
        offset += 4;
      }
    }

    // 4. Color (UInt8 × 4 RGBA)
    const u8 = new Uint8Array(buffer, offset, colorBytes);
    for (let i = 0; i < colorBytes; i++) {
      u8[i] = this.colors[i];
    }
    offset += colorBytes;

    // 5. Feature IDs (UInt64 little-endian per feature)
    for (let i = 0; i < fCount; i++) {
      view.setUint32(offset, ranges[i].id >>> 0, true);
      offset += 4;
      view.setUint32(offset, 0, true);
      offset += 4;
    }

    // 6. Face Ranges (2 × UInt32 inclusive [startFace, endFace])
    for (let i = 0; i < fCount; i++) {
      view.setUint32(offset, ranges[i].startFace >>> 0, true);
      offset += 4;
      view.setUint32(offset, ranges[i].endFace >>> 0, true);
      offset += 4;
    }

    return buffer;
  }
}

/** Parse CSS hex color (#rgb or #rrggbb) into RGBA 0..255 tuple */
function hexToRgba(hex: string, alpha = 1): RgbaTuple {
  let clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((ch) => ch + ch)
      .join('');
  }
  const num = parseInt(clean, 16);
  if (!Number.isFinite(num)) return [16, 185, 129, Math.round(alpha * 255)];
  return [
    (num >> 16) & 255,
    (num >> 8) & 255,
    num & 255,
    Math.max(0, Math.min(255, Math.round(alpha * 255))),
  ];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 1) + 1) % 1;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(hue + 1 / 3) * 255),
    Math.round(hue2rgb(hue) * 255),
    Math.round(hue2rgb(hue - 1 / 3) * 255),
  ];
}

/** Bake 3DEP DEM shader into an offscreen canvas when no raster imagery overlay is active */
function bakeDemShaderCanvas(demGrid: ElevationGrid, shaderMode: TerrainShaderMode): HTMLCanvasElement {
  const { cols, rows, minM, maxM } = demGrid;
  const reliefM = Math.max(10, maxM - minM);
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const img = ctx.createImageData(cols, rows);
  const data = img.data;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const d = computeGridDerivatives(demGrid, c, r, 315, 44, 1.5);
      let red = 128;
      let green = 128;
      let blue = 128;

      if (shaderMode === 'slope') {
        const s = Math.min(1, d.slopeDeg / 38);
        [red, green, blue] = hslToRgb(0.36 * (1 - s), 0.72, 0.44);
      } else if (shaderMode === 'aspect') {
        [red, green, blue] = hslToRgb(d.aspectDeg / 360, 0.58, 0.48);
      } else if (shaderMode === 'hillshade') {
        const g = 0.25 + (d.hillshade / 255) * 0.65;
        red = Math.round(Math.min(1, g * 0.94) * 255);
        green = Math.round(Math.min(1, g * 0.97) * 255);
        blue = Math.round(Math.min(1, g) * 255);
      } else {
        const t = Math.max(0, Math.min(1, (d.elevationM - minM) / reliefM));
        if (t < 0.35) {
          red = Math.round((0.22 + t * 0.5) * 255);
          green = Math.round((0.46 + t * 0.35) * 255);
          blue = Math.round((0.3 + t * 0.1) * 255);
        } else if (t < 0.7) {
          red = Math.round((0.45 + (t - 0.35) * 0.6) * 255);
          green = Math.round((0.56 - (t - 0.35) * 0.18) * 255);
          blue = Math.round(0.34 * 255);
        } else {
          red = Math.round(Math.min(1, 0.68 + (t - 0.7) * 0.5) * 255);
          green = Math.round(Math.min(1, 0.58 + (t - 0.7) * 0.55) * 255);
          blue = Math.round(Math.min(1, 0.48 + (t - 0.7) * 0.65) * 255);
        }
      }

      const idx = (r * cols + c) * 4;
      data[idx] = red;
      data[idx + 1] = green;
      data[idx + 2] = blue;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Convert an HTMLCanvasElement to a JPEG Uint8Array for I3S texture storage */
async function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.9): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Failed to encode terrain texture to JPEG'));
      },
      'image/jpeg',
      quality
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Add a 3D prism tube segment between two geographic points (visible from all angles in I3S) */
function add3DSegmentPrism(
  mesh: SlpkMeshBuilder,
  p0: Vec3,
  p1: Vec3,
  halfWidthM: number,
  halfHeightM: number,
  color: RgbaTuple,
  mPerDegLon: number,
  mPerDegLat: number
): void {
  const dxM = (p1.x - p0.x) * mPerDegLon;
  const dyM = (p1.y - p0.y) * mPerDegLat;
  const horizLen = Math.hypot(dxM, dyM);

  // Horizontal perpendicular vector (in meters)
  let pxM = halfWidthM;
  let pyM = 0;
  if (horizLen > 1e-4) {
    pxM = (-dyM / horizLen) * halfWidthM;
    pyM = (dxM / horizLen) * halfWidthM;
  }

  const dLon = pxM / mPerDegLon;
  const dLat = pyM / mPerDegLat;

  const a0: Vec3 = { x: p0.x - dLon, y: p0.y - dLat, z: p0.z + halfHeightM };
  const b0: Vec3 = { x: p0.x + dLon, y: p0.y + dLat, z: p0.z + halfHeightM };
  const c0: Vec3 = { x: p0.x + dLon, y: p0.y + dLat, z: p0.z - halfHeightM };
  const d0: Vec3 = { x: p0.x - dLon, y: p0.y - dLat, z: p0.z - halfHeightM };

  const a1: Vec3 = { x: p1.x - dLon, y: p1.y - dLat, z: p1.z + halfHeightM };
  const b1: Vec3 = { x: p1.x + dLon, y: p1.y + dLat, z: p1.z + halfHeightM };
  const c1: Vec3 = { x: p1.x + dLon, y: p1.y + dLat, z: p1.z - halfHeightM };
  const d1: Vec3 = { x: p1.x - dLon, y: p1.y - dLat, z: p1.z - halfHeightM };

  // Top, Right, Bottom, Left faces (CCW outward)
  mesh.addFlatQuad(a0, a1, b1, b0, color, mPerDegLon, mPerDegLat);
  mesh.addFlatQuad(b0, b1, c1, c0, color, mPerDegLon, mPerDegLat);
  mesh.addFlatQuad(c0, c1, d1, d0, color, mPerDegLon, mPerDegLat);
  mesh.addFlatQuad(d0, d1, a1, a0, color, mPerDegLon, mPerDegLat);
}

/** Add a vertical cylinder in geographic space (for point beacons, masts, drop-lines) */
function addVerticalCylinder(
  mesh: SlpkMeshBuilder,
  lon: number,
  lat: number,
  zBottom: number,
  zTop: number,
  radiusBottomM: number,
  radiusTopM: number,
  sides: number,
  color: RgbaTuple,
  mPerDegLon: number,
  mPerDegLat: number
): void {
  const topCenter: Vec3 = { x: lon, y: lat, z: zTop };
  const botCenter: Vec3 = { x: lon, y: lat, z: zBottom };

  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const b0: Vec3 = {
      x: lon + (c0 * radiusBottomM) / mPerDegLon,
      y: lat + (s0 * radiusBottomM) / mPerDegLat,
      z: zBottom,
    };
    const b1: Vec3 = {
      x: lon + (c1 * radiusBottomM) / mPerDegLon,
      y: lat + (s1 * radiusBottomM) / mPerDegLat,
      z: zBottom,
    };
    const t0: Vec3 = {
      x: lon + (c0 * radiusTopM) / mPerDegLon,
      y: lat + (s0 * radiusTopM) / mPerDegLat,
      z: zTop,
    };
    const t1: Vec3 = {
      x: lon + (c1 * radiusTopM) / mPerDegLon,
      y: lat + (s1 * radiusTopM) / mPerDegLat,
      z: zTop,
    };

    mesh.addFlatQuad(b0, b1, t1, t0, color, mPerDegLon, mPerDegLat);
    mesh.addFlatTriangle(topCenter, t0, t1, color, mPerDegLon, mPerDegLat);
    mesh.addFlatTriangle(botCenter, b1, b0, color, mPerDegLon, mPerDegLat);
  }
}

/** Add an octahedron marker head in geographic space (matches 3D point beacons) */
function addOctahedron(
  mesh: SlpkMeshBuilder,
  lon: number,
  lat: number,
  zCenter: number,
  radiusM: number,
  color: RgbaTuple,
  mPerDegLon: number,
  mPerDegLat: number
): void {
  const rx = radiusM / mPerDegLon;
  const ry = radiusM / mPerDegLat;
  const top: Vec3 = { x: lon, y: lat, z: zCenter + radiusM };
  const bot: Vec3 = { x: lon, y: lat, z: zCenter - radiusM };
  const ring: Vec3[] = [
    { x: lon + rx, y: lat, z: zCenter },
    { x: lon, y: lat + ry, z: zCenter },
    { x: lon - rx, y: lat, z: zCenter },
    { x: lon, y: lat - ry, z: zCenter },
  ];

  for (let i = 0; i < 4; i++) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % 4];
    mesh.addFlatTriangle(p0, p1, top, color, mPerDegLon, mPerDegLat);
    mesh.addFlatTriangle(p1, p0, bot, color, mPerDegLon, mPerDegLat);
  }
}

function sanitizeFileSlug(name: string): string {
  const slug = name
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'TopoPress_3D_Terrain';
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().toUpperCase();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16).toUpperCase();
  });
}

/**
 * Exports everything currently visible in the 3D Terrain window (DEM surface mesh,
 * draped imagery/raster/shader texture, optional geological base plinth, visible 3D
 * draped/elevated vector overlays & beacons, and active terrain profile line & pins)
 * into a standards-compliant Esri I3S 1.8 Scene Layer Package (.slpk).
 */
export async function export3DSceneToSLPK(options: SlpkExportOptions): Promise<SlpkExportSummary> {
  const {
    layerName,
    demGrid,
    overlayCanvas,
    shaderMode,
    isDarkTheme,
    verticalExaggeration,
    includePlinth,
    includeVectors,
    vectorLayers,
    vectorElevModes,
    profileLine,
    profilePoints,
    onProgress,
  } = options;

  onProgress?.('Building 3D terrain mesh...', 10);

  const { bbox, cols, rows, values, minM } = demGrid;
  const { minLon, maxLon, minLat, maxLat } = bbox;
  const lonSpan = Math.max(1e-9, maxLon - minLon);
  const latSpan = Math.max(1e-9, maxLat - minLat);
  const midLat = (minLat + maxLat) / 2;
  const mPerDegLat = 110975;
  const mPerDegLon = Math.max(1000, 111320 * Math.cos((midLat * Math.PI) / 180));
  const widthM = lonSpan * mPerDegLon;
  const heightM = latSpan * mPerDegLat;
  const maxSpanM = Math.max(widthM, heightM, 100);
  const zExag = Math.max(0.1, verticalExaggeration);

  const scaleElevM = (rawM: number): number => minM + (rawM - minM) * zExag;

  // 1. Precompute Terrain Grid Vertices & Smooth ENU Vertex Normals
  const gridPos: Vec3[] = new Array(rows * cols);
  const gridNorm: Vec3[] = new Array(rows * cols);
  const cellX = widthM / Math.max(1, cols - 1);
  const cellY = heightM / Math.max(1, rows - 1);

  for (let r = 0; r < rows; r++) {
    const v = r / Math.max(1, rows - 1);
    const lat = maxLat - v * latSpan;
    for (let c = 0; c < cols; c++) {
      const u = c / Math.max(1, cols - 1);
      const lon = minLon + u * lonSpan;
      const idx = r * cols + c;
      gridPos[idx] = { x: lon, y: lat, z: scaleElevM(values[idx]) };
    }
  }

  for (let r = 0; r < rows; r++) {
    const rPrev = Math.max(0, r - 1);
    const rNext = Math.min(rows - 1, r + 1);
    const dyM = Math.max(1e-4, (rNext - rPrev) * cellY);
    for (let c = 0; c < cols; c++) {
      const cPrev = Math.max(0, c - 1);
      const cNext = Math.min(cols - 1, c + 1);
      const dxM = Math.max(1e-4, (cNext - cPrev) * cellX);

      const dzDx = (gridPos[r * cols + cNext].z - gridPos[r * cols + cPrev].z) / dxM;
      // r increases southward, so north derivative is (rPrev - rNext)
      const dzDy = (gridPos[rPrev * cols + c].z - gridPos[rNext * cols + c].z) / dyM;

      let nx = -dzDx;
      let ny = -dzDy;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      gridNorm[r * cols + c] = { x: nx, y: ny, z: nz };
    }
  }

  // Build Node 1: Textured Terrain Surface Mesh
  const terrainMesh = new SlpkMeshBuilder(true);
  const white: RgbaTuple = [255, 255, 255, 255];
  terrainMesh.beginFeature();

  for (let r = 0; r < rows - 1; r++) {
    const v0 = r / (rows - 1);
    const v1 = (r + 1) / (rows - 1);
    for (let c = 0; c < cols - 1; c++) {
      const u0 = c / (cols - 1);
      const u1 = (c + 1) / (cols - 1);

      const iTL = r * cols + c;
      const iTR = r * cols + (c + 1);
      const iBL = (r + 1) * cols + c;
      const iBR = (r + 1) * cols + (c + 1);

      // CCW winding when viewed from +Z (above):
      // Tri 1: TL -> BL -> BR
      terrainMesh.addTriangle(
        gridPos[iTL],
        gridPos[iBL],
        gridPos[iBR],
        gridNorm[iTL],
        gridNorm[iBL],
        gridNorm[iBR],
        white,
        [u0, v0],
        [u0, v1],
        [u1, v1]
      );
      // Tri 2: TL -> BR -> TR
      terrainMesh.addTriangle(
        gridPos[iTL],
        gridPos[iBR],
        gridPos[iTR],
        gridNorm[iTL],
        gridNorm[iBR],
        gridNorm[iTR],
        white,
        [u0, v0],
        [u1, v1],
        [u1, v0]
      );
    }
  }
  terrainMesh.endFeature();

  // 2. Encode Terrain Draped Texture (Overlay Canvas or Baked 3DEP Shader)
  onProgress?.('Encoding draped terrain texture...', 32);
  const texCanvas = overlayCanvas ?? bakeDemShaderCanvas(demGrid, shaderMode);
  const textureJpeg = await canvasToJpegBytes(texCanvas, 0.9);

  // 3. Build Node 2: Vertex-Colored 3D Overlays (Plinth + Visible Vectors + Profile Line & Pins)
  onProgress?.('Converting 3D vectors & overlays...', 52);
  const overlayMesh = new SlpkMeshBuilder(false);
  let vectorFeatureCount = 0;

  // Proportional sizing matched to the 3D scene scale (22 world units across maxSpanM)
  const unitM = maxSpanM / 22;

  // 3a. Optional Geological Base Plinth Skirt
  if (includePlinth) {
    const plinthColor: RgbaTuple = isDarkTheme ? [30, 41, 59, 255] : [100, 116, 139, 255];
    const plinthBottomZ = minM - Math.max(unitM * 0.45, (demGrid.maxM - minM) * zExag * 0.08);
    overlayMesh.beginFeature();

    // North edge (r = 0, c = 0..cols-2) — outward normal +Y (north)
    for (let c = 0; c < cols - 1; c++) {
      const t0 = gridPos[c];
      const t1 = gridPos[c + 1];
      const b0: Vec3 = { x: t0.x, y: t0.y, z: plinthBottomZ };
      const b1: Vec3 = { x: t1.x, y: t1.y, z: plinthBottomZ };
      overlayMesh.addFlatQuad(t0, t1, b1, b0, plinthColor, mPerDegLon, mPerDegLat);
    }
    // South edge (r = rows-1, c = 0..cols-2) — outward normal -Y (south)
    for (let c = 0; c < cols - 1; c++) {
      const t0 = gridPos[(rows - 1) * cols + c];
      const t1 = gridPos[(rows - 1) * cols + c + 1];
      const b0: Vec3 = { x: t0.x, y: t0.y, z: plinthBottomZ };
      const b1: Vec3 = { x: t1.x, y: t1.y, z: plinthBottomZ };
      overlayMesh.addFlatQuad(b0, b1, t1, t0, plinthColor, mPerDegLon, mPerDegLat);
    }
    // West edge (c = 0, r = 0..rows-2) — outward normal -X (west)
    for (let r = 0; r < rows - 1; r++) {
      const t0 = gridPos[r * cols];
      const t1 = gridPos[(r + 1) * cols];
      const b0: Vec3 = { x: t0.x, y: t0.y, z: plinthBottomZ };
      const b1: Vec3 = { x: t1.x, y: t1.y, z: plinthBottomZ };
      overlayMesh.addFlatQuad(b0, b1, t1, t0, plinthColor, mPerDegLon, mPerDegLat);
    }
    // East edge (c = cols-1, r = 0..rows-2) — outward normal +X (east)
    for (let r = 0; r < rows - 1; r++) {
      const t0 = gridPos[r * cols + (cols - 1)];
      const t1 = gridPos[(r + 1) * cols + (cols - 1)];
      const b0: Vec3 = { x: t0.x, y: t0.y, z: plinthBottomZ };
      const b1: Vec3 = { x: t1.x, y: t1.y, z: plinthBottomZ };
      overlayMesh.addFlatQuad(t0, t1, b1, b0, plinthColor, mPerDegLon, mPerDegLat);
    }
    // Bottom cap (outward normal -Z)
    const sw: Vec3 = { x: minLon, y: minLat, z: plinthBottomZ };
    const se: Vec3 = { x: maxLon, y: minLat, z: plinthBottomZ };
    const ne: Vec3 = { x: maxLon, y: maxLat, z: plinthBottomZ };
    const nw: Vec3 = { x: minLon, y: maxLat, z: plinthBottomZ };
    overlayMesh.addFlatQuad(sw, nw, ne, se, plinthColor, mPerDegLon, mPerDegLat);

    overlayMesh.endFeature();
  }

  // Helpers matching TerrainViewport3D clipping & densification
  const cellLon = lonSpan / Math.max(1, cols - 1);
  const cellLat = latSpan / Math.max(1, rows - 1);
  const inExpandedBBox = (lon: number, lat: number): boolean =>
    lon >= minLon - lonSpan * 0.25 &&
    lon <= maxLon + lonSpan * 0.25 &&
    lat >= minLat - latSpan * 0.25 &&
    lat <= maxLat + latSpan * 0.25;

  const coordsOverlapBBox = (coords: LonLat[]): boolean => {
    let cMinLon = Infinity;
    let cMaxLon = -Infinity;
    let cMinLat = Infinity;
    let cMaxLat = -Infinity;
    for (const pt of coords) {
      if (pt[0] < cMinLon) cMinLon = pt[0];
      if (pt[0] > cMaxLon) cMaxLon = pt[0];
      if (pt[1] < cMinLat) cMinLat = pt[1];
      if (pt[1] > cMaxLat) cMaxLat = pt[1];
    }
    return !(cMaxLon < minLon || cMinLon > maxLon || cMaxLat < minLat || cMinLat > maxLat);
  };

  const toGeoPoint = (
    lon: number,
    lat: number,
    overrideElevM: number | null,
    zOffsetM: number
  ): Vec3 => {
    const cLon = Math.max(minLon, Math.min(maxLon, lon));
    const cLat = Math.max(minLat, Math.min(maxLat, lat));
    const rawElev = overrideElevM !== null ? overrideElevM : sampleGridElevationM(demGrid, cLon, cLat);
    return { x: cLon, y: cLat, z: scaleElevM(rawElev) + zOffsetM };
  };

  const buildGeoPolyline = (
    coords: LonLat[],
    mode: VectorElevationMode,
    feature: NonNullable<GISLayer['features']>[number],
    zOffsetM: number
  ): Vec3[] => {
    const out: Vec3[] = [];
    for (let idx = 0; idx < coords.length; idx++) {
      const curr = coords[idx];
      const next = coords[idx + 1];
      const zCurr = mode === 'elevation' ? extractFeatureElevationM(feature, curr) : null;
      if (inExpandedBBox(curr[0], curr[1])) {
        out.push(toGeoPoint(curr[0], curr[1], zCurr, zOffsetM));
      }
      if (
        next &&
        mode === 'drape' &&
        (inExpandedBBox(curr[0], curr[1]) || inExpandedBBox(next[0], next[1]))
      ) {
        const stepsLon = Math.abs(next[0] - curr[0]) / Math.max(1e-6, cellLon * 1.4);
        const stepsLat = Math.abs(next[1] - curr[1]) / Math.max(1e-6, cellLat * 1.4);
        const subSteps = Math.min(20, Math.floor(Math.max(stepsLon, stepsLat)));
        for (let s = 1; s < subSteps; s++) {
          const t = s / subSteps;
          const iLon = curr[0] + (next[0] - curr[0]) * t;
          const iLat = curr[1] + (next[1] - curr[1]) * t;
          if (inExpandedBBox(iLon, iLat)) {
            out.push(toGeoPoint(iLon, iLat, null, zOffsetM));
          }
        }
      }
    }
    return out;
  };

  // 3b. Visible 3D Vector Layers
  if (includeVectors) {
    const lineHalfW = Math.max(0.35, unitM * 0.045);
    const lineHalfH = Math.max(0.25, unitM * 0.032);
    const drapeLiftM = Math.max(0.5, unitM * 0.06);

    for (const layer of vectorLayers) {
      if (!layer.features || layer.features.length === 0) continue;
      const elevMode: VectorElevationMode = vectorElevModes[layer.id] ?? 'drape';
      const strokeScale = Math.max(0.6, Math.min(2.5, (layer.symbology?.strokeWidth ?? 2) / 2));

      for (const f of layer.features) {
        const strokeHex = resolveFeatureStrokeColor(layer, f);
        const rgba = hexToRgba(strokeHex, layer.opacity);

        if (f.geometry.type === 'LineString') {
          const coords = f.geometry.coordinates as LonLat[];
          if (!coordsOverlapBBox(coords)) continue;
          const pts = buildGeoPolyline(coords, elevMode, f, elevMode === 'drape' ? drapeLiftM : 0.25);
          if (pts.length < 2) continue;

          overlayMesh.beginFeature();
          for (let i = 0; i < pts.length - 1; i++) {
            add3DSegmentPrism(
              overlayMesh,
              pts[i],
              pts[i + 1],
              lineHalfW * strokeScale,
              lineHalfH * strokeScale,
              rgba,
              mPerDegLon,
              mPerDegLat
            );
          }
          overlayMesh.endFeature();
          vectorFeatureCount++;
        } else if (f.geometry.type === 'Polygon') {
          const ring = (f.geometry.coordinates as LonLat[][])[0] ?? [];
          if (ring.length < 3 || !coordsOverlapBBox(ring)) continue;
          const pts = buildGeoPolyline(ring, elevMode, f, elevMode === 'drape' ? drapeLiftM * 1.15 : 0.3);
          if (pts.length < 3) continue;

          overlayMesh.beginFeature();
          for (let i = 0; i < pts.length - 1; i++) {
            add3DSegmentPrism(
              overlayMesh,
              pts[i],
              pts[i + 1],
              lineHalfW * strokeScale,
              lineHalfH * strokeScale,
              rgba,
              mPerDegLon,
              mPerDegLat
            );
          }

          // Vertical drop-lines for elevated polygons
          if (elevMode === 'elevation') {
            const stride = Math.max(1, Math.floor(ring.length / 16));
            const dropRadiusM = Math.max(0.2, unitM * 0.018);
            const dropRgba: RgbaTuple = [rgba[0], rgba[1], rgba[2], Math.round(rgba[3] * 0.65)];
            for (let k = 0; k < ring.length; k += stride) {
              const pt = ring[k];
              if (pt[0] < minLon || pt[0] > maxLon || pt[1] < minLat || pt[1] > maxLat) continue;
              const zM = extractFeatureElevationM(f, pt);
              if (zM === null) continue;
              const topP = toGeoPoint(pt[0], pt[1], zM, 0.3);
              const groundP = toGeoPoint(pt[0], pt[1], null, 0.1);
              if (Math.abs(topP.z - groundP.z) > unitM * 0.1) {
                addVerticalCylinder(
                  overlayMesh,
                  topP.x,
                  topP.y,
                  Math.min(groundP.z, topP.z),
                  Math.max(groundP.z, topP.z),
                  dropRadiusM,
                  dropRadiusM,
                  6,
                  dropRgba,
                  mPerDegLon,
                  mPerDegLat
                );
              }
            }
          }
          overlayMesh.endFeature();
          vectorFeatureCount++;
        } else if (f.geometry.type === 'Point') {
          const coord = f.geometry.coordinates as LonLat;
          const [lon, lat] = coord;
          if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
          const zM = elevMode === 'elevation' ? extractFeatureElevationM(f, coord) : null;
          const p = toGeoPoint(lon, lat, zM, 0);
          const groundP = toGeoPoint(lon, lat, null, 0);

          overlayMesh.beginFeature();
          // Base cylinder
          addVerticalCylinder(
            overlayMesh,
            p.x,
            p.y,
            p.z,
            p.z + unitM * 0.07,
            unitM * 0.2,
            unitM * 0.16,
            10,
            [51, 65, 85, 255],
            mPerDegLon,
            mPerDegLat
          );
          // Mast cylinder
          addVerticalCylinder(
            overlayMesh,
            p.x,
            p.y,
            p.z + unitM * 0.05,
            p.z + unitM * 0.52,
            unitM * 0.035,
            unitM * 0.035,
            8,
            [226, 232, 240, 255],
            mPerDegLon,
            mPerDegLat
          );
          // Colored Octahedron head
          addOctahedron(
            overlayMesh,
            p.x,
            p.y,
            p.z + unitM * 0.6,
            unitM * 0.15,
            rgba,
            mPerDegLon,
            mPerDegLat
          );

          // Plumb line if hovering above terrain
          if (elevMode === 'elevation' && Math.abs(p.z - groundP.z) > unitM * 0.1) {
            addVerticalCylinder(
              overlayMesh,
              p.x,
              p.y,
              Math.min(groundP.z, p.z),
              Math.max(groundP.z, p.z),
              Math.max(0.2, unitM * 0.02),
              Math.max(0.2, unitM * 0.02),
              6,
              rgba,
              mPerDegLon,
              mPerDegLat
            );
          }
          overlayMesh.endFeature();
          vectorFeatureCount++;
        }
      }
    }
  }

  // 3c. Active 3D Terrain Profile Line & Placed Profile Points
  if (profileLine) {
    const profSteps = 48;
    const profPts: Vec3[] = [];
    const profLiftM = Math.max(0.6, unitM * 0.08);
    for (let s = 0; s <= profSteps; s++) {
      const t = s / profSteps;
      const lon = profileLine[0][0] + (profileLine[1][0] - profileLine[0][0]) * t;
      const lat = profileLine[0][1] + (profileLine[1][1] - profileLine[0][1]) * t;
      if (inExpandedBBox(lon, lat)) {
        profPts.push(toGeoPoint(lon, lat, null, profLiftM));
      }
    }
    if (profPts.length >= 2) {
      const orange: RgbaTuple = [249, 115, 22, 255];
      overlayMesh.beginFeature();
      for (let i = 0; i < profPts.length - 1; i++) {
        add3DSegmentPrism(
          overlayMesh,
          profPts[i],
          profPts[i + 1],
          Math.max(0.45, unitM * 0.055),
          Math.max(0.3, unitM * 0.04),
          orange,
          mPerDegLon,
          mPerDegLat
        );
      }
      overlayMesh.endFeature();
    }

    for (const pt of profilePoints) {
      if (!inExpandedBBox(pt.lon, pt.lat)) continue;
      const wp = toGeoPoint(pt.lon, pt.lat, null, profLiftM);
      overlayMesh.beginFeature();
      addVerticalCylinder(
        overlayMesh,
        wp.x,
        wp.y,
        wp.z,
        wp.z + unitM * 0.7,
        unitM * 0.032,
        unitM * 0.032,
        8,
        [14, 165, 233, 255],
        mPerDegLon,
        mPerDegLat
      );
      addOctahedron(
        overlayMesh,
        wp.x,
        wp.y,
        wp.z + unitM * 0.76,
        unitM * 0.14,
        [56, 189, 248, 255],
        mPerDegLon,
        mPerDegLat
      );
      overlayMesh.endFeature();
    }
  }

  // 4. Compute Scene & Node Bounding Volumes
  onProgress?.('Serializing I3S binary geometry...', 72);
  const hasOverlayNode = overlayMesh.faceCount > 0;
  const terrainBounds = terrainMesh.computeBounds();
  const terrainBin = terrainMesh.toI3sBinary(terrainBounds.center);

  let overlayBounds: ReturnType<SlpkMeshBuilder['computeBounds']> | null = null;
  let overlayBin: ArrayBuffer | null = null;
  if (hasOverlayNode) {
    overlayBounds = overlayMesh.computeBounds();
    overlayBin = overlayMesh.toI3sBinary(overlayBounds.center);
  }

  // Combined root bounds
  const rootMinLon = hasOverlayNode ? Math.min(terrainMesh.minLon, overlayMesh.minLon) : terrainMesh.minLon;
  const rootMaxLon = hasOverlayNode ? Math.max(terrainMesh.maxLon, overlayMesh.maxLon) : terrainMesh.maxLon;
  const rootMinLat = hasOverlayNode ? Math.min(terrainMesh.minLat, overlayMesh.minLat) : terrainMesh.minLat;
  const rootMaxLat = hasOverlayNode ? Math.max(terrainMesh.maxLat, overlayMesh.maxLat) : terrainMesh.maxLat;
  const rootMinZ = hasOverlayNode ? Math.min(terrainMesh.minZ, overlayMesh.minZ) : terrainMesh.minZ;
  const rootMaxZ = hasOverlayNode ? Math.max(terrainMesh.maxZ, overlayMesh.maxZ) : terrainMesh.maxZ;

  const rootCenter: [number, number, number] = [
    (rootMinLon + rootMaxLon) / 2,
    (rootMinLat + rootMaxLat) / 2,
    (rootMinZ + rootMaxZ) / 2,
  ];
  const rootHalfSize: [number, number, number] = [
    Math.max(0.5, ((rootMaxLon - rootMinLon) * mPerDegLon) / 2),
    Math.max(0.5, ((rootMaxLat - rootMinLat) * mPerDegLat) / 2),
    Math.max(0.5, (rootMaxZ - rootMinZ) / 2),
  ];
  const rootRadius = Math.hypot(rootHalfSize[0], rootHalfSize[1], rootHalfSize[2]);
  const rootMbs: [number, number, number, number] = [
    rootCenter[0],
    rootCenter[1],
    rootCenter[2],
    rootRadius,
  ];

  const spatialReference = { wkid: 4326, latestWkid: 4326 };
  const heightModelInfo = {
    heightModel: 'gravity_related_height',
    vertCRS: 'EGM96',
    heightUnit: 'meter',
  };

  const layerUuid = generateUuid();
  const childIndices = hasOverlayNode ? [1, 2] : [1];
  const nodeCount = hasOverlayNode ? 3 : 2;

  // 5. Build Esri I3S 1.8 Scene Layer Descriptor (3dSceneLayer.json)
  const sceneLayerDoc = {
    id: 0,
    href: './layers/0',
    layerType: 'IntegratedMesh',
    spatialReference,
    alias: layerName,
    name: layerName,
    description: `TopoPress GIS 3D Terrain Scene (${cols}×${rows} DEM, ${zExag.toFixed(1)}× Z-scale${
      vectorFeatureCount > 0 ? `, ${vectorFeatureCount} 3D vector features` : ''
    })`,
    copyrightText: 'TopoPress GIS · USGS 3DEP',
    capabilities: ['View', 'Query'],
    ZFactor: 1.0,
    heightModelInfo,
    fullExtent: {
      xmin: rootMinLon,
      ymin: rootMinLat,
      xmax: rootMaxLon,
      ymax: rootMaxLat,
      zmin: rootMinZ,
      zmax: rootMaxZ,
      spatialReference,
    },
    store: {
      id: layerUuid,
      profile: 'meshpyramids',
      resourcePattern: ['3dNodeIndexDocument', 'SharedResource', 'Geometry', 'Texture'],
      rootNode: './nodes/root',
      version: '1.8',
      extent: [rootMinLon, rootMinLat, rootMaxLon, rootMaxLat],
      indexCRS: 'http://www.opengis.net/def/crs/EPSG/0/4326',
      vertexCRS: 'http://www.opengis.net/def/crs/EPSG/0/4326',
      normalReferenceFrame: 'east-north-up',
      nidEncoding: 'application/vnd.esri.i3s.json+gzip; version=1.8',
      featureEncoding: 'application/vnd.esri.i3s.json+gzip; version=1.8',
      geometryEncoding: 'application/octet-stream; version=1.8',
      textureEncoding: ['image/jpeg'],
      lodType: 'MeshPyramid',
      lodModel: 'node-switching',
      defaultGeometrySchema: {
        geometryType: 'triangles',
        header: [
          { property: 'vertexCount', type: 'UInt32' },
          { property: 'featureCount', type: 'UInt32' },
        ],
        topology: 'PerAttributeArray',
        ordering: ['position', 'normal', 'uv0', 'color'],
        vertexAttributes: {
          position: { valueType: 'Float32', valuesPerElement: 3 },
          normal: { valueType: 'Float32', valuesPerElement: 3 },
          uv0: { valueType: 'Float32', valuesPerElement: 2 },
          color: { valueType: 'UInt8', valuesPerElement: 4 },
        },
        featureAttributeOrder: ['id', 'faceRange'],
        featureAttributes: {
          id: { valueType: 'UInt64', valuesPerElement: 1 },
          faceRange: { valueType: 'UInt32', valuesPerElement: 2 },
        },
      },
    },
    nodePages: {
      nodesPerPage: 64,
      lodSelectionMetricType: 'maxScreenThresholdSQ',
    },
    materialDefinitions: [
      {
        pbrMetallicRoughness: {
          baseColorTexture: { textureSetDefinitionId: 0 },
          metallicFactor: 0.02,
          roughnessFactor: 0.9,
        },
        alphaMode: 'opaque',
        doubleSided: true,
        cullFace: 'none',
      },
      ...(hasOverlayNode
        ? [
            {
              pbrMetallicRoughness: {
                baseColorFactor: [1, 1, 1, 1],
                metallicFactor: 0.15,
                roughnessFactor: 0.55,
              },
              alphaMode: 'opaque',
              doubleSided: true,
              cullFace: 'none',
            },
          ]
        : []),
    ],
    textureSetDefinitions: [
      {
        formats: [{ name: '0', format: 'jpg' }],
      },
    ],
    geometryDefinitions: [
      {
        topology: 'triangle',
        geometryBuffers: [
          {
            offset: 8,
            position: { type: 'Float32', component: 3, encoding: 'none', binding: 'per-vertex' },
            normal: { type: 'Float32', component: 3, encoding: 'none', binding: 'per-vertex' },
            uv0: { type: 'Float32', component: 2, encoding: 'none', binding: 'per-vertex' },
            color: { type: 'UInt8', component: 4, encoding: 'none', binding: 'per-vertex' },
            featureId: { type: 'UInt64', component: 1, binding: 'per-feature' },
            faceRange: { type: 'UInt32', component: 2, binding: 'per-feature' },
          },
        ],
      },
      ...(hasOverlayNode
        ? [
            {
              topology: 'triangle',
              geometryBuffers: [
                {
                  offset: 8,
                  position: { type: 'Float32', component: 3, encoding: 'none', binding: 'per-vertex' },
                  normal: { type: 'Float32', component: 3, encoding: 'none', binding: 'per-vertex' },
                  color: { type: 'UInt8', component: 4, encoding: 'none', binding: 'per-vertex' },
                  featureId: { type: 'UInt64', component: 1, binding: 'per-feature' },
                  faceRange: { type: 'UInt32', component: 2, binding: 'per-feature' },
                },
              ],
            },
          ]
        : []),
    ],
  };

  // 6. Build I3S 1.7/1.8 Node Page (nodepages/0.json)
  const nodePageNodes: Array<Record<string, unknown>> = [
    {
      index: 0,
      parentIndex: 0,
      children: childIndices,
      obb: {
        center: rootCenter,
        halfSize: rootHalfSize,
        quaternion: [0, 0, 0, 1],
      },
      lodThreshold: 0,
    },
    {
      index: 1,
      parentIndex: 0,
      obb: {
        center: terrainBounds.center,
        halfSize: terrainBounds.halfSize,
        quaternion: [0, 0, 0, 1],
      },
      lodThreshold: 0,
      mesh: {
        geometry: {
          definition: 0,
          resource: 1,
          vertexCount: terrainMesh.vertexCount,
          featureCount: 1,
        },
        material: {
          definition: 0,
          resource: 1,
          texelCountHint: texCanvas.width * texCanvas.height,
        },
      },
    },
  ];

  if (hasOverlayNode && overlayBounds) {
    nodePageNodes.push({
      index: 2,
      parentIndex: 0,
      obb: {
        center: overlayBounds.center,
        halfSize: overlayBounds.halfSize,
        quaternion: [0, 0, 0, 1],
      },
      lodThreshold: 0,
      mesh: {
        geometry: {
          definition: 1,
          resource: 2,
          vertexCount: overlayMesh.vertexCount,
          featureCount: Math.max(1, vectorFeatureCount + (includePlinth ? 1 : 0)),
        },
        material: {
          definition: 1,
        },
      },
    });
  }

  // 7. Build I3S 1.6 Compatibility Node Index Documents (for older readers / Global Mapper)
  const rootNodeDoc = {
    id: 'root',
    level: 0,
    version: layerUuid,
    mbs: rootMbs,
    obb: {
      center: rootCenter,
      halfSize: rootHalfSize,
      quaternion: [0, 0, 0, 1],
    },
    children: [
      {
        id: '1',
        href: '../1',
        mbs: terrainBounds.mbs,
        obb: {
          center: terrainBounds.center,
          halfSize: terrainBounds.halfSize,
          quaternion: [0, 0, 0, 1],
        },
      },
      ...(hasOverlayNode && overlayBounds
        ? [
            {
              id: '2',
              href: '../2',
              mbs: overlayBounds.mbs,
              obb: {
                center: overlayBounds.center,
                halfSize: overlayBounds.halfSize,
                quaternion: [0, 0, 0, 1],
              },
            },
          ]
        : []),
    ],
  };

  const terrainNodeDoc = {
    id: '1',
    level: 1,
    version: layerUuid,
    mbs: terrainBounds.mbs,
    obb: {
      center: terrainBounds.center,
      halfSize: terrainBounds.halfSize,
      quaternion: [0, 0, 0, 1],
    },
    parentNode: { id: 'root', href: '../root', mbs: rootMbs },
    lodSelection: [{ metricType: 'maxScreenThreshold', maxError: 0 }],
    geometryData: [{ href: './geometries/0' }],
    textureData: [{ href: './textures/0' }],
    sharedResource: { href: './shared' },
  };

  const terrainSharedResource = {
    materialDefinitions: {
      mat0: {
        name: 'terrain_material',
        type: 'standard',
        params: {
          vertexRegions: false,
          vertexColors: false,
          reflectivity: 0.05,
          shininess: 0.1,
          ambient: [0.3, 0.3, 0.3],
          diffuse: [1, 1, 1],
          specular: [0.05, 0.05, 0.05],
          renderMode: 'textured',
        },
      },
    },
    textureDefinitions: {
      tex0: {
        encoding: ['image/jpeg'],
        wrap: ['none'],
        atlas: false,
        uvSet: 'uv0',
        channels: 'rgb',
        images: [
          {
            id: '0',
            size: texCanvas.width,
            pixelInWorldUnits: widthM / Math.max(1, texCanvas.width),
            href: ['../textures/0'],
          },
        ],
      },
    },
  };

  const overlayNodeDoc =
    hasOverlayNode && overlayBounds
      ? {
          id: '2',
          level: 1,
          version: layerUuid,
          mbs: overlayBounds.mbs,
          obb: {
            center: overlayBounds.center,
            halfSize: overlayBounds.halfSize,
            quaternion: [0, 0, 0, 1],
          },
          parentNode: { id: 'root', href: '../root', mbs: rootMbs },
          lodSelection: [{ metricType: 'maxScreenThreshold', maxError: 0 }],
          geometryData: [{ href: './geometries/0' }],
          sharedResource: { href: './shared' },
        }
      : null;

  const overlaySharedResource = {
    materialDefinitions: {
      mat1: {
        name: 'overlay_vertex_color',
        type: 'standard',
        params: {
          vertexRegions: false,
          vertexColors: true,
          reflectivity: 0.15,
          shininess: 0.35,
          ambient: [0.35, 0.35, 0.35],
          diffuse: [1, 1, 1],
          specular: [0.15, 0.15, 0.15],
          renderMode: 'solid',
        },
      },
    },
  };

  // 8. Package into an Uncompressed (STORE) ZIP Archive with .slpk Extension
  onProgress?.('Packaging .slpk archive...', 88);
  const zip = new JSZip();

  zip.file(
    'metadata.json',
    JSON.stringify(
      {
        I3SVersion: '1.8',
        nodeCount,
        folderPattern: 'BASIC',
      },
      null,
      2
    )
  );
  zip.file('3dSceneLayer.json', JSON.stringify(sceneLayerDoc, null, 2));
  zip.file('nodepages/0.json', JSON.stringify({ nodes: nodePageNodes }, null, 2));

  // Root & Node 1 (Terrain Mesh + Draped Texture)
  zip.file('nodes/root/3dNodeIndexDocument.json', JSON.stringify(rootNodeDoc, null, 2));
  zip.file('nodes/1/3dNodeIndexDocument.json', JSON.stringify(terrainNodeDoc, null, 2));
  zip.file('nodes/1/shared/sharedResource.json', JSON.stringify(terrainSharedResource, null, 2));
  zip.file('nodes/1/geometries/0.bin', terrainBin);
  zip.file('nodes/1/textures/0.jpg', textureJpeg);

  // Node 2 (3D Vectors, Beacons, Profile Line & Pins, Base Plinth)
  if (hasOverlayNode && overlayBin && overlayNodeDoc) {
    zip.file('nodes/2/3dNodeIndexDocument.json', JSON.stringify(overlayNodeDoc, null, 2));
    zip.file('nodes/2/shared/sharedResource.json', JSON.stringify(overlaySharedResource, null, 2));
    zip.file('nodes/2/geometries/0.bin', overlayBin);
  }

  // Esri SLPK mandates STORE (uncompressed) entries for direct random-access reading
  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'STORE',
    mimeType: 'application/octet-stream',
  });

  onProgress?.('SLPK export complete', 100);

  return {
    blob,
    filename: `${sanitizeFileSlug(layerName)}.slpk`,
    terrainTriangles: terrainMesh.faceCount,
    overlayTriangles: overlayMesh.faceCount,
    vectorFeatureCount,
    textureWidth: texCanvas.width,
    textureHeight: texCanvas.height,
    sizeBytes: blob.size,
  };
}
