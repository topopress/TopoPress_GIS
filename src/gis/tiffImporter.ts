/**
 * TopoPress GIS — Unified GeoTIFF Inspector, Geolocation Verifier, RGB Imagery & DEM Importer
 *
 * Allows any imported .tif / .tiff / .geotiff to be loaded as EITHER:
 *   1. Georeferenced RGB / Visual Imagery (orthophoto, aerial, satellite, scanned map)
 *   2. Georeferenced Elevation Grid (DEM) for shading, contours, profiles, compare & 3D terrain
 *
 * Uses proj4 (via projectionEngine) for survey-grade coordinate transformation across
 * WGS84, NAD83, NAD83(2011), UTM, all US State Plane zones, Albers, WKT .prj files,
 * and embedded GeoTIFF GeoKeys (including ProjectedCSTypeGeoKey = 32767).
 */
import { fromArrayBuffer, type GeoTIFFImage } from 'geotiff';
import type {
  BBox,
  CRSDefinition,
  ElevationGridData,
  GeoreferencedImageData,
  GISLayer,
  LonLat,
  TerrainShaderMode,
} from './types';
import {
  FT_TO_M,
  projectToWGS84,
  resolveGeoKeysToProj4,
  resolveProj4Def,
  US_FT_TO_M,
  type ResolvedProjection,
} from './projectionEngine';
import { cornersHaveSkew, parseWorldFileText, type WorldFileParams } from './worldFile';
import { createDEMLayerFromGrid } from './demCompare';
import { haversineDistanceM } from './geoprocessing';

export type TiffImportMode = 'rgb' | 'dem';

export interface TiffInspectionResult {
  file: File;
  fileName: string;
  buffer: ArrayBuffer;
  width: number;
  height: number;
  samplesPerPixel: number;
  bitsPerSample: number;
  sampleFormat: number; // 1=uint, 2=int, 3=float
  photometric: number; // 1=BlackIsZero, 2=RGB, 3=Palette, 6=YCbCr
  gdalNoData: number | null;
  verticalUnitDetected: 'm' | 'ft' | null;
  verticalIsUsFoot: boolean;
  recommendedMode: TiffImportMode;
  recommendedReason: string;
  /** Raw 4 outer corners [TL, TR, BR, BL] in native raster CRS (null if completely unreferenced) */
  rawCorners: [[number, number], [number, number], [number, number], [number, number]] | null;
  rawBounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  hasAffineSkew: boolean;
  geoRefSource: 'World File' | 'GeoTIFF Tags' | 'None';
  worldFile?: WorldFileParams;
  prjText?: string | null;
  geoKeys: Record<string, unknown>;
  /** Automatically detected projection (from GeoKeys, .prj, geographic bounds, or project CRS) */
  detectedProjection: ResolvedProjection | null;
  crsSourceLabel: string;
}

export interface TiffGeolocationPreview {
  valid: boolean;
  georeferenced: boolean;
  crsCode: string;
  crsLabel: string;
  bbox: BBox;
  corners: [LonLat, LonLat, LonLat, LonLat];
  center: LonLat;
  hasRotation: boolean;
  distanceFromViewM: number;
  warning: string | null;
}

function isGeoExtent(minX: number, minY: number, maxX: number, maxY: number): boolean {
  return (
    Number.isFinite(minX) &&
    Number.isFinite(minY) &&
    Number.isFinite(maxX) &&
    Number.isFinite(maxY) &&
    minX >= -180.5 &&
    maxX <= 180.5 &&
    minY >= -90.5 &&
    maxY <= 90.5 &&
    maxX > minX &&
    maxY > minY
  );
}

function cornersToBBox(corners: [LonLat, LonLat, LonLat, LonLat]): BBox {
  const lons = corners.map((c) => c[0]);
  const lats = corners.map((c) => c[1]);
  return {
    minLon: Math.min(...lons),
    maxLon: Math.max(...lons),
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
  };
}

function buildFallbackFootprint(
  width: number,
  height: number,
  fallbackBBox: BBox
): { bbox: BBox; corners: [LonLat, LonLat, LonLat, LonLat] } {
  const aspect = width / Math.max(1, height);
  const centerLon = (fallbackBBox.minLon + fallbackBBox.maxLon) / 2;
  const centerLat = (fallbackBBox.minLat + fallbackBBox.maxLat) / 2;
  const spanLat = Math.max(0.002, (fallbackBBox.maxLat - fallbackBBox.minLat) * 0.65);
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const spanLon = (spanLat * aspect) / cosLat;
  const bbox: BBox = {
    minLon: centerLon - spanLon / 2,
    maxLon: centerLon + spanLon / 2,
    minLat: centerLat - spanLat / 2,
    maxLat: centerLat + spanLat / 2,
  };
  return {
    bbox,
    corners: [
      [bbox.minLon, bbox.maxLat],
      [bbox.maxLon, bbox.maxLat],
      [bbox.maxLon, bbox.minLat],
      [bbox.minLon, bbox.minLat],
    ],
  };
}

/** Extract exact 4 outer raw raster corners [TL, TR, BR, BL] from GeoTIFF tags or paired world file */
function extractRawCornersFromTiff(
  image: GeoTIFFImage,
  width: number,
  height: number,
  geoKeys: Record<string, unknown>,
  worldFile?: WorldFileParams
): {
  rawCorners: [[number, number], [number, number], [number, number], [number, number]] | null;
  hasAffineSkew: boolean;
  geoRefSource: 'World File' | 'GeoTIFF Tags' | 'None';
} {
  // 1. Paired .tfw / .tifw / .wld world file takes precedence when explicitly provided alongside TIFF
  if (worldFile) {
    const pt = (px: number, py: number): [number, number] => [
      worldFile.C + worldFile.A * px + worldFile.B * py,
      worldFile.F + worldFile.D * px + worldFile.E * py,
    ];
    return {
      rawCorners: [
        pt(-0.5, -0.5),
        pt(width - 0.5, -0.5),
        pt(width - 0.5, height - 0.5),
        pt(-0.5, height - 0.5),
      ],
      hasAffineSkew: Math.abs(worldFile.B) > 1e-12 || Math.abs(worldFile.D) > 1e-12,
      geoRefSource: 'World File',
    };
  }

  const fd = (image.fileDirectory ?? {}) as unknown as Record<string, unknown>;
  const isPixelIsPoint = geoKeys.GTRasterTypeGeoKey === 2;
  const colMin = isPixelIsPoint ? -0.5 : 0;
  const rowMin = isPixelIsPoint ? -0.5 : 0;
  const colMax = isPixelIsPoint ? width - 0.5 : width;
  const rowMax = isPixelIsPoint ? height - 0.5 : height;

  // 2. ModelTransformation (4x4 affine matrix, handles rotated/skewed GeoTIFFs)
  const mt = fd.ModelTransformation as ArrayLike<number> | undefined;
  if (mt && mt.length >= 8) {
    const m0 = Number(mt[0]);
    const m1 = Number(mt[1]);
    const m3 = Number(mt[3]);
    const m4 = Number(mt[4]);
    const m5 = Number(mt[5]);
    const m7 = Number(mt[7]);
    if ([m0, m1, m3, m4, m5, m7].every(Number.isFinite) && (Math.abs(m0) > 1e-15 || Math.abs(m1) > 1e-15)) {
      const pt = (c: number, r: number): [number, number] => [
        m0 * c + m1 * r + m3,
        m4 * c + m5 * r + m7,
      ];
      return {
        rawCorners: [
          pt(colMin, rowMin),
          pt(colMax, rowMin),
          pt(colMax, rowMax),
          pt(colMin, rowMax),
        ],
        hasAffineSkew: Math.abs(m1) > 1e-12 || Math.abs(m4) > 1e-12,
        geoRefSource: 'GeoTIFF Tags',
      };
    }
  }

  // 3. ModelTiepoint + ModelPixelScale
  const tie = fd.ModelTiepoint as ArrayLike<number> | undefined;
  const scale = fd.ModelPixelScale as ArrayLike<number> | undefined;
  if (tie && tie.length >= 6 && scale && scale.length >= 2) {
    const ti = Number(tie[0]);
    const tj = Number(tie[1]);
    const tx = Number(tie[3]);
    const ty = Number(tie[4]);
    const sx = Number(scale[0]);
    const sy = Number(scale[1]);
    if ([ti, tj, tx, ty, sx, sy].every(Number.isFinite) && Math.abs(sx) > 1e-15 && Math.abs(sy) > 1e-15) {
      const xLeft = tx + (colMin - ti) * sx;
      const xRight = tx + (colMax - ti) * sx;
      const yTop = ty - (rowMin - tj) * sy;
      const yBottom = ty - (rowMax - tj) * sy;
      return {
        rawCorners: [
          [xLeft, yTop],
          [xRight, yTop],
          [xRight, yBottom],
          [xLeft, yBottom],
        ],
        hasAffineSkew: false,
        geoRefSource: 'GeoTIFF Tags',
      };
    }
  }

  // 4. geotiff.js getBoundingBox fallback
  try {
    const bb = image.getBoundingBox();
    if (bb && bb.length === 4 && bb.every((n) => Number.isFinite(n))) {
      const [minX, minY, maxX, maxY] = bb;
      return {
        rawCorners: [
          [minX, maxY],
          [maxX, maxY],
          [maxX, minY],
          [minX, minY],
        ],
        hasAffineSkew: false,
        geoRefSource: 'GeoTIFF Tags',
      };
    }
  } catch {
    // Unreferenced plain TIFF
  }

  return { rawCorners: null, hasAffineSkew: false, geoRefSource: 'None' };
}

/**
 * Fast header inspection of a .tif / .tiff / .geotiff file without decoding pixel data yet.
 */
export async function inspectTiffFile(
  file: File,
  worldFileEntry: { text: string; fileName: string } | null,
  prjText: string | null,
  projectCrs: string,
  customCrsList?: CRSDefinition[]
): Promise<TiffInspectionResult> {
  const buffer = await file.arrayBuffer();
  const tiff = await fromArrayBuffer(buffer);
  const image = await tiff.getImage();

  const width = image.getWidth();
  const height = image.getHeight();
  if (width < 2 || height < 2) {
    throw new Error(`TIFF "${file.name}" has invalid dimensions (${width}×${height}).`);
  }

  const samplesPerPixel = image.getSamplesPerPixel();
  const bpsRaw = image.getBitsPerSample();
  const bitsPerSample = Array.isArray(bpsRaw) ? Number(bpsRaw[0] ?? 8) : Number(bpsRaw ?? 8);

  const fd = (image.fileDirectory ?? {}) as unknown as Record<string, unknown>;
  const sfRaw = fd.SampleFormat as ArrayLike<number> | number | undefined;
  const sampleFormat =
    typeof sfRaw === 'number'
      ? sfRaw
      : sfRaw && sfRaw.length > 0
        ? Number(sfRaw[0])
        : 1;
  const photometric = Number(fd.PhotometricInterpretation ?? (samplesPerPixel >= 3 ? 2 : 1));
  const gdalNoData = image.getGDALNoData();

  const geoKeys = (image.getGeoKeys?.() ?? {}) as Record<string, unknown>;
  const verticalKey =
    typeof geoKeys.VerticalUnitsGeoKey === 'number' ? geoKeys.VerticalUnitsGeoKey : undefined;
  const verticalUnitDetected: 'm' | 'ft' | null =
    verticalKey === 9002 || verticalKey === 9003
      ? 'ft'
      : verticalKey === 9001
        ? 'm'
        : null;
  const verticalIsUsFoot = verticalKey === 9003;

  // Smart recommendation: RGB Image vs Elevation DEM
  let recommendedMode: TiffImportMode;
  let recommendedReason: string;
  if (samplesPerPixel >= 3 || photometric === 2 || photometric === 3 || photometric === 6) {
    recommendedMode = 'rgb';
    const typeLabel =
      photometric === 3
        ? 'Palette-color'
        : photometric === 6
          ? 'YCbCr'
          : samplesPerPixel >= 4
            ? 'RGBA'
            : 'RGB';
    recommendedReason = `${samplesPerPixel}-band ${bitsPerSample}-bit ${typeLabel} imagery detected`;
  } else if (sampleFormat === 3) {
    recommendedMode = 'dem';
    recommendedReason = `1-band ${bitsPerSample}-bit IEEE Float elevation grid detected`;
  } else if (bitsPerSample >= 16 && (gdalNoData !== null || verticalUnitDetected !== null || sampleFormat === 2)) {
    recommendedMode = 'dem';
    recommendedReason = `1-band ${bitsPerSample}-bit elevation grid detected`;
  } else if (bitsPerSample >= 16) {
    recommendedMode = 'dem';
    recommendedReason = `1-band ${bitsPerSample}-bit raster (switch to RGB Image if this is grayscale imagery)`;
  } else {
    recommendedMode = 'rgb';
    recommendedReason = `1-band 8-bit raster (looks like grayscale imagery — switch to DEM if elevations)`;
  }

  let worldFile: WorldFileParams | undefined;
  if (worldFileEntry) {
    worldFile = parseWorldFileText(worldFileEntry.text, worldFileEntry.fileName);
  }

  const { rawCorners, hasAffineSkew, geoRefSource } = extractRawCornersFromTiff(
    image,
    width,
    height,
    geoKeys,
    worldFile
  );

  let rawBounds: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  if (rawCorners) {
    const xs = rawCorners.map((p) => p[0]);
    const ys = rawCorners.map((p) => p[1]);
    rawBounds = {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
    };
  }

  // Resolve CRS in priority order:
  // 1. GeoTIFF GeoKeys -> 2. Paired .prj WKT -> 3. Direct geographic degrees -> 4. Active Project CRS
  let detectedProjection: ResolvedProjection | null = null;
  let crsSourceLabel = 'Unrecognized — select CRS below';

  const fromGeoKeys = resolveGeoKeysToProj4(geoKeys, customCrsList);
  if (fromGeoKeys) {
    detectedProjection = fromGeoKeys;
    crsSourceLabel = fromGeoKeys.source || 'GeoTIFF GeoKeys';
  }

  if (!detectedProjection && prjText && prjText.trim()) {
    const fromPrj = resolveProj4Def(prjText, customCrsList);
    if (fromPrj) {
      detectedProjection = fromPrj;
      crsSourceLabel = '.prj Sidecar WKT';
    }
  }

  if (!detectedProjection && rawBounds && isGeoExtent(rawBounds.minX, rawBounds.minY, rawBounds.maxX, rawBounds.maxY)) {
    const geo = resolveProj4Def('EPSG:4326', customCrsList);
    if (geo) {
      detectedProjection = geo;
      crsSourceLabel = 'Geographic Lat/Lon Coordinates';
    }
  }

  if (!detectedProjection && rawCorners) {
    const projCrs = resolveProj4Def(projectCrs, customCrsList);
    if (projCrs && projCrs.units !== 'degrees') {
      const test = rawCorners.map((pt) => projectToWGS84(pt, projCrs.def, customCrsList));
      if (test.every((p): p is LonLat => p !== null)) {
        const bb = cornersToBBox(test as [LonLat, LonLat, LonLat, LonLat]);
        if (bb.maxLon - bb.minLon > 1e-7 && bb.maxLon - bb.minLon < 60 && bb.maxLat - bb.minLat < 60) {
          detectedProjection = projCrs;
          crsSourceLabel = `Project CRS (${projCrs.code})`;
        }
      }
    }
  }

  return {
    file,
    fileName: file.name,
    buffer,
    width,
    height,
    samplesPerPixel,
    bitsPerSample,
    sampleFormat,
    photometric,
    gdalNoData,
    verticalUnitDetected,
    verticalIsUsFoot,
    recommendedMode,
    recommendedReason,
    rawCorners,
    rawBounds,
    hasAffineSkew,
    geoRefSource,
    worldFile,
    prjText,
    geoKeys,
    detectedProjection,
    crsSourceLabel,
  };
}

/**
 * Evaluate exact WGS84 geolocation for a TIFF using either auto-detected CRS or a user-selected CRS / PROJ4 / WKT.
 */
export function evaluateTiffGeolocation(
  inspection: TiffInspectionResult,
  crsSelection: string, // '__AUTO__', '__UNREFERENCED__', 'EPSG:xxxx', or custom PROJ4/WKT
  fallbackBBox: BBox,
  customCrsList?: CRSDefinition[]
): TiffGeolocationPreview {
  const viewCenter: LonLat = [
    (fallbackBBox.minLon + fallbackBBox.maxLon) / 2,
    (fallbackBBox.minLat + fallbackBBox.maxLat) / 2,
  ];

  if (!inspection.rawCorners || crsSelection === '__UNREFERENCED__') {
    const fb = buildFallbackFootprint(inspection.width, inspection.height, fallbackBBox);
    const center: LonLat = [(fb.bbox.minLon + fb.bbox.maxLon) / 2, (fb.bbox.minLat + fb.bbox.maxLat) / 2];
    return {
      valid: true,
      georeferenced: false,
      crsCode: 'EPSG:4326',
      crsLabel: 'Unreferenced (placed in current map view)',
      bbox: fb.bbox,
      corners: fb.corners,
      center,
      hasRotation: false,
      distanceFromViewM: 0,
      warning: inspection.rawCorners
        ? 'Georeferencing ignored — image will be placed in current viewport.'
        : 'No GeoTIFF spatial tags or .tfw world file found. Image will be placed in current view.',
    };
  }

  const resolved: ResolvedProjection | null =
    crsSelection === '__AUTO__'
      ? inspection.detectedProjection
      : resolveProj4Def(crsSelection, customCrsList);

  if (!resolved) {
    const fb = buildFallbackFootprint(inspection.width, inspection.height, fallbackBBox);
    return {
      valid: false,
      georeferenced: false,
      crsCode: 'UNKNOWN',
      crsLabel: 'CRS not recognized',
      bbox: fb.bbox,
      corners: fb.corners,
      center: viewCenter,
      hasRotation: false,
      distanceFromViewM: 0,
      warning: 'Could not recognize CRS — pick your project CRS (e.g. State Plane or UTM) from the dropdown.',
    };
  }

  const projected: LonLat[] = [];
  for (const pt of inspection.rawCorners) {
    const ll = projectToWGS84(pt, resolved.def, customCrsList);
    if (!ll) {
      const fb = buildFallbackFootprint(inspection.width, inspection.height, fallbackBBox);
      return {
        valid: false,
        georeferenced: false,
        crsCode: resolved.code,
        crsLabel: resolved.label,
        bbox: fb.bbox,
        corners: fb.corners,
        center: viewCenter,
        hasRotation: false,
        distanceFromViewM: 0,
        warning: `Coordinates cannot be projected with ${resolved.code}. Choose the CRS that matches this file's coordinates.`,
      };
    }
    projected.push(ll);
  }

  const corners = projected as [LonLat, LonLat, LonLat, LonLat];
  const bbox = cornersToBBox(corners);
  const center: LonLat = [(bbox.minLon + bbox.maxLon) / 2, (bbox.minLat + bbox.maxLat) / 2];
  const spanLon = bbox.maxLon - bbox.minLon;
  const spanLat = bbox.maxLat - bbox.minLat;
  const distanceFromViewM = haversineDistanceM(viewCenter, center);

  let warning: string | null = null;
  if (spanLon <= 1e-8 || spanLat <= 1e-8) {
    warning = 'Projected extent collapsed to a point — check whether the selected CRS units (ft vs m vs degrees) match the file.';
  } else if (spanLon > 40 || spanLat > 40) {
    warning = `Projected extent spans ${spanLon.toFixed(1)}° × ${spanLat.toFixed(1)}° — verify the CRS and units.`;
  } else if (distanceFromViewM > 150_000) {
    const distMi = Math.round(distanceFromViewM / 1609.344);
    warning = `Located ${distMi.toLocaleString()} mi from current map view. If this isn't right, select your file's CRS above.`;
  }

  return {
    valid: true,
    georeferenced: true,
    crsCode: resolved.code,
    crsLabel: resolved.label,
    bbox,
    corners,
    center,
    hasRotation: inspection.hasAffineSkew || cornersHaveSkew(corners),
    distanceFromViewM,
    warning,
  };
}

function canvasToImage(canvas: HTMLCanvasElement): Promise<{ image: HTMLImageElement; imageUrl: string }> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode rendered TIFF image.'));
        return;
      }
      const imageUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => resolve({ image: img, imageUrl });
      img.onerror = () => {
        URL.revokeObjectURL(imageUrl);
        reject(new Error('Failed to decode rendered TIFF bitmap.'));
      };
      img.src = imageUrl;
    }, 'image/png');
  });
}

/**
 * Import an inspected TIFF file as a Georeferenced RGB / Visual Imagery layer.
 * Supports 8-bit/16-bit RGB/RGBA, YCbCr JPEG-compressed GeoTIFFs, Palette TIFFs,
 * and 1-band grayscale imagery with optional transparent black-collar / NoData masking.
 */
export async function importTiffAsRGBLayer(
  inspection: TiffInspectionResult,
  geo: TiffGeolocationPreview,
  options: {
    layerName?: string;
    transparentBlackCollar?: boolean;
  } = {}
): Promise<GISLayer> {
  const tiff = await fromArrayBuffer(inspection.buffer);
  const image = await tiff.getImage();

  const maxDim = 3072;
  const scale =
    inspection.width > maxDim || inspection.height > maxDim
      ? Math.min(maxDim / inspection.width, maxDim / inspection.height)
      : 1;
  const outW = Math.max(2, Math.round(inspection.width * scale));
  const outH = Math.max(2, Math.round(inspection.height * scale));
  const pixelCount = outW * outH;
  const transparentBlack = options.transparentBlackCollar ?? false;
  const noData = inspection.gdalNoData;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create 2D canvas for TIFF rendering.');
  const imgData = ctx.createImageData(outW, outH);
  const rgba = imgData.data;

  const isMultiBandColor =
    inspection.samplesPerPixel >= 3 ||
    inspection.photometric === 2 ||
    inspection.photometric === 3 ||
    inspection.photometric === 6;

  if (isMultiBandColor && inspection.bitsPerSample <= 8) {
    // Use geotiff.js readRGB which handles RGB, RGBA, Palette, YCbCr, CMYK & planar layouts natively
    const rgb = (await image.readRGB({
      width: outW,
      height: outH,
      interleave: true,
      enableAlpha: true,
    })) as Uint8Array | Uint8ClampedArray;

    const stride = rgb.length >= pixelCount * 4 ? 4 : 3;
    for (let i = 0; i < pixelCount; i++) {
      const r = rgb[i * stride];
      const g = rgb[i * stride + 1];
      const b = rgb[i * stride + 2];
      let a = stride === 4 ? rgb[i * stride + 3] : 255;

      if (transparentBlack && r === 0 && g === 0 && b === 0) {
        a = 0;
      }
      if (noData !== null && r === noData && g === noData && b === noData) {
        a = 0;
      }

      const off = i * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = a;
    }
  } else if (isMultiBandColor) {
    // 16-bit or float multi-band RGB/RGBA imagery — compute robust stretch per channel
    const rasters = await image.readRasters({
      width: outW,
      height: outH,
      interleave: false,
    });
    const rBand = rasters[0] as ArrayLike<number>;
    const gBand = (rasters[1] ?? rasters[0]) as ArrayLike<number>;
    const bBand = (rasters[2] ?? rasters[0]) as ArrayLike<number>;
    const aBand = inspection.samplesPerPixel >= 4 ? (rasters[3] as ArrayLike<number>) : null;

    // Sample values to find robust dynamic range (handles 12-bit, 16-bit, or normalized 0..1 floats)
    const sampleMax = (band: ArrayLike<number>): { lo: number; hi: number } => {
      const vals: number[] = [];
      const step = Math.max(1, Math.floor(pixelCount / 16000));
      for (let i = 0; i < pixelCount; i += step) {
        const v = Number(band[i]);
        if (!Number.isFinite(v)) continue;
        if (noData !== null && Math.abs(v - noData) < 1e-5) continue;
        if (transparentBlack && v === 0) continue;
        vals.push(v);
      }
      if (vals.length === 0) return { lo: 0, hi: 255 };
      vals.sort((a, b) => a - b);
      const lo = vals[Math.floor(vals.length * 0.01)];
      const hi = vals[Math.floor(vals.length * 0.99)];
      return { lo, hi: hi > lo ? hi : lo + 1 };
    };

    const rStat = sampleMax(rBand);
    const gStat = sampleMax(gBand);
    const bStat = sampleMax(bBand);
    const aMax = aBand ? (inspection.bitsPerSample > 8 ? 65535 : 255) : 255;

    for (let i = 0; i < pixelCount; i++) {
      const rv = Number(rBand[i]);
      const gv = Number(gBand[i]);
      const bv = Number(bBand[i]);
      const isInvalid =
        !Number.isFinite(rv) ||
        !Number.isFinite(gv) ||
        !Number.isFinite(bv) ||
        (noData !== null && rv === noData && gv === noData && bv === noData);

      const r = isInvalid ? 0 : Math.max(0, Math.min(255, Math.round(((rv - rStat.lo) / (rStat.hi - rStat.lo)) * 255)));
      const g = isInvalid ? 0 : Math.max(0, Math.min(255, Math.round(((gv - gStat.lo) / (gStat.hi - gStat.lo)) * 255)));
      const b = isInvalid ? 0 : Math.max(0, Math.min(255, Math.round(((bv - bStat.lo) / (bStat.hi - bStat.lo)) * 255)));
      let a = isInvalid ? 0 : aBand ? Math.max(0, Math.min(255, Math.round((Number(aBand[i]) / aMax) * 255))) : 255;

      if (transparentBlack && rv === 0 && gv === 0 && bv === 0) {
        a = 0;
      }

      const off = i * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = a;
    }
  } else {
    // Single-band grayscale imagery (8-bit, 16-bit, or float)
    const rasters = await image.readRasters({
      samples: [0],
      width: outW,
      height: outH,
      interleave: false,
    });
    const band = rasters[0] as ArrayLike<number>;
    const vals: number[] = [];
    const step = Math.max(1, Math.floor(pixelCount / 20000));
    for (let i = 0; i < pixelCount; i += step) {
      const v = Number(band[i]);
      if (!Number.isFinite(v)) continue;
      if (noData !== null && Math.abs(v - noData) < 1e-5) continue;
      if (v <= -9998.5) continue;
      vals.push(v);
    }
    vals.sort((a, b) => a - b);
    const lo = inspection.bitsPerSample <= 8 ? 0 : (vals[Math.floor(vals.length * 0.02)] ?? 0);
    const hi =
      inspection.bitsPerSample <= 8
        ? 255
        : (vals[Math.floor(vals.length * 0.98)] ?? lo + 1);
    const span = Math.max(1e-6, hi - lo);
    const invert = inspection.photometric === 0; // WhiteIsZero

    for (let i = 0; i < pixelCount; i++) {
      const v = Number(band[i]);
      const isNoData =
        !Number.isFinite(v) ||
        (noData !== null && Math.abs(v - noData) < 1e-5) ||
        v <= -9998.5;
      let gray = isNoData ? 0 : Math.max(0, Math.min(255, Math.round(((v - lo) / span) * 255)));
      if (invert && !isNoData) gray = 255 - gray;
      const a = isNoData || (transparentBlack && v === 0) ? 0 : 255;
      const off = i * 4;
      rgba[off] = gray;
      rgba[off + 1] = gray;
      rgba[off + 2] = gray;
      rgba[off + 3] = a;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const { image: htmlImg, imageUrl } = await canvasToImage(canvas);

  const baseName =
    options.layerName?.trim() || inspection.fileName.replace(/\.[^.]+$/, '');

  const geoImg: GeoreferencedImageData = {
    imageUrl,
    image: htmlImg,
    width: outW,
    height: outH,
    bbox: geo.bbox,
    corners: geo.corners,
    hasRotation: geo.hasRotation,
    worldFile: inspection.worldFile,
    georeferenced: geo.georeferenced,
    sourceFileName: inspection.fileName,
  };

  return {
    id: `geotiff-rgb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: baseName,
    kind: 'raster',
    group: 'Imported Rasters',
    visible: true,
    opacity: 1,
    blendMode: 'source-over',
    crs: geo.crsCode,
    format: `GeoTIFF RGB (${inspection.samplesPerPixel}-band)`,
    bounds: geo.bbox,
    georeferencedImage: geoImg,
    metadata: {
      Dimensions: `${inspection.width.toLocaleString()} × ${inspection.height.toLocaleString()} px`,
      Bands: `${inspection.samplesPerPixel} band${inspection.samplesPerPixel === 1 ? '' : 's'} (${inspection.bitsPerSample}-bit)`,
      Georeferencing: geo.georeferenced ? `${inspection.geoRefSource} · ${geo.crsCode}` : 'Unreferenced (placed in view)',
      Source: inspection.fileName,
    },
  };
}

/**
 * Import an inspected TIFF file as a Georeferenced Elevation Grid (DEM) layer
 * using the exact user-verified CRS & geolocation preview.
 */
export async function importTiffAsDEMLayer(
  inspection: TiffInspectionResult,
  geo: TiffGeolocationPreview,
  options: {
    layerName?: string;
    verticalUnit: 'auto' | 'm' | 'ft';
    shaderMode?: TerrainShaderMode;
  }
): Promise<GISLayer> {
  const tiff = await fromArrayBuffer(inspection.buffer);
  const image = await tiff.getImage();

  const maxDim = 1536;
  const scale =
    inspection.width > maxDim || inspection.height > maxDim
      ? Math.min(maxDim / inspection.width, maxDim / inspection.height)
      : 1;
  const outCols = Math.max(2, Math.round(inspection.width * scale));
  const outRows = Math.max(2, Math.round(inspection.height * scale));

  const rasters = await image.readRasters({
    samples: [0],
    width: outCols,
    height: outRows,
    interleave: false,
  });

  const band0 = rasters[0] as ArrayLike<number>;
  if (!band0 || band0.length < outCols * outRows) {
    throw new Error(`Could not read elevation band from GeoTIFF "${inspection.fileName}".`);
  }

  const resolvedUnit: 'm' | 'ft' =
    options.verticalUnit !== 'auto'
      ? options.verticalUnit
      : inspection.verticalUnitDetected ?? 'm';
  const zScale =
    resolvedUnit === 'ft'
      ? inspection.verticalIsUsFoot
        ? US_FT_TO_M
        : FT_TO_M
      : 1.0;

  const noDataVal = inspection.gdalNoData;
  const values = new Float32Array(outCols * outRows);
  let minM = Infinity;
  let maxM = -Infinity;
  let validCount = 0;

  for (let i = 0; i < outCols * outRows; i++) {
    const raw = Number(band0[i]);
    const isNoData =
      !Number.isFinite(raw) ||
      (noDataVal !== null && Math.abs(raw - noDataVal) <= Math.max(1e-5, Math.abs(noDataVal) * 1e-6)) ||
      raw <= -9998.5 ||
      raw <= -32767.5 ||
      Math.abs(raw) > 1e8;

    if (isNoData) {
      values[i] = Number.NaN;
    } else {
      const m = raw * zScale;
      values[i] = m;
      if (m < minM) minM = m;
      if (m > maxM) maxM = m;
      validCount++;
    }
  }

  if (validCount === 0) {
    throw new Error(`GeoTIFF "${inspection.fileName}" contains no valid elevation cells.`);
  }

  const grid: ElevationGridData = {
    cols: outCols,
    rows: outRows,
    bbox: geo.bbox,
    nativeBounds: inspection.rawBounds ?? undefined,
    nativeCrs: geo.crsCode,
    values,
    minM,
    maxM,
    noDataValue: noDataVal ?? -9999,
    source: `GeoTIFF (${inspection.fileName})`,
    originalVerticalUnit: resolvedUnit,
    georeferenced: geo.georeferenced,
  };

  const baseName =
    options.layerName?.trim() || inspection.fileName.replace(/\.[^.]+$/, '');

  return createDEMLayerFromGrid(
    baseName,
    'GeoTIFF DEM',
    grid,
    options.shaderMode ?? 'hypsometric',
    'Imported DEMs'
  );
}
