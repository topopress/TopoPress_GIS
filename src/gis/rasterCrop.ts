/**
 * Universal Raster Layer Polygon Cropping Engine
 *
 * Crops ANY raster or imagery layer in TopoPress GIS by a selected or drawn polygon
 * so the cropped result appears immediately in the 2D and 3D map views without exporting:
 * - Elevation Grids (DEMs / Terrain Compare / Raster Calc / Vector Grids):
 *     Materializes a trimmed Float32Array ElevationGridData with exact polygon NaN masking
 *     (or applies a reversible non-destructive cropMask in-place).
 * - Georeferenced Images (RGB GeoTIFF / JPG+JGW / PNG+PGW):
 *     Materializes a tightly cropped, alpha-masked transparent PNG GeoreferencedImageData
 *     preserving full affine georeferencing (or applies a reversible cropMask in-place).
 * - Tiled / Online / Procedural Layers (Google Imagery, USGS Topo, NAIP, WMS, WMTS,
 *   MBTiles, Terrain Shader):
 *     Applies a crisp, zoom-independent live vector polygon clip mask (cropMask) that
 *     renders seamlessly at every zoom level in 2D, 3D, and exports.
 */

import type {
  BBox,
  CropPolygonMask,
  ElevationGridData,
  GeoreferencedImageData,
  GISLayer,
  LonLat,
} from './types';
import { createDEMLayerFromGrid } from './demCompare';
import { pointInCropMask } from './polygonCrop';

export type RasterCropOutputMode = 'new-layer' | 'in-place';

export interface CropRasterOptions {
  mask: CropPolygonMask;
  outputMode: RasterCropOutputMode;
  invert?: boolean;
  outputName?: string;
}

export interface CropRasterResult {
  layer: GISLayer;
  summary: string;
  zoomBBox: BBox;
}

/** True for any layer that can be cropped as a raster/imagery layer */
export function isCroppableRasterLayer(layer: GISLayer): boolean {
  return (
    layer.kind === 'raster' ||
    layer.kind === 'xyz' ||
    layer.kind === 'wms' ||
    layer.kind === 'wmts'
  );
}

/** Human-friendly description of the raster layer's backing type */
export function describeRasterLayerType(layer: GISLayer): string {
  if (layer.elevationGrid) {
    return `Elevation Grid (${layer.elevationGrid.cols}×${layer.elevationGrid.rows})`;
  }
  if (layer.georeferencedImage) {
    return `Georeferenced Image (${layer.georeferencedImage.width}×${layer.georeferencedImage.height}px)`;
  }
  if (layer.mbtiles) {
    return `MBTiles Archive (z${layer.mbtiles.minZoom}–z${layer.mbtiles.maxZoom})`;
  }
  if (layer.kind === 'raster' && layer.rasterShader) {
    return 'Terrain Shader Raster';
  }
  if (layer.kind === 'wms') return 'OGC WMS Layer';
  if (layer.kind === 'wmts') return 'OGC WMTS Layer';
  if (layer.kind === 'xyz') return 'Online XYZ Imagery / Basemap';
  return layer.format || 'Raster Layer';
}

/** Compute the spatial intersection of two WGS84 bounding boxes, or null if disjoint */
export function intersectBBox(a: BBox, b: BBox): BBox | null {
  const minLon = Math.max(a.minLon, b.minLon);
  const minLat = Math.max(a.minLat, b.minLat);
  const maxLon = Math.min(a.maxLon, b.maxLon);
  const maxLat = Math.min(a.maxLat, b.maxLat);
  if (maxLon <= minLon || maxLat <= minLat) return null;
  return { minLon, minLat, maxLon, maxLat };
}

/** Get the intrinsic bounding box of a raster layer (if bounded) */
export function getRasterLayerBBox(layer: GISLayer): BBox | null {
  if (layer.elevationGrid) return layer.elevationGrid.bbox;
  if (layer.georeferencedImage) return layer.georeferencedImage.bbox;
  if (layer.mbtiles) return layer.mbtiles.bounds;
  if (layer.bounds) return layer.bounds;
  return null;
}

/**
 * Materialize a cropped & trimmed ElevationGridData where cells outside (or inside
 * when invert=true) the polygon mask are set to NaN (transparent NoData).
 */
export function cropElevationGridByPolygon(
  grid: ElevationGridData,
  mask: CropPolygonMask,
  invert = false
): { grid: ElevationGridData; validCells: number } {
  const { cols, rows, bbox, values } = grid;
  const lonSpan = bbox.maxLon - bbox.minLon;
  const latSpan = bbox.maxLat - bbox.minLat;
  if (cols < 1 || rows < 1 || lonSpan <= 0 || latSpan <= 0) {
    throw new Error('Source elevation grid has invalid dimensions or extent.');
  }

  let colMin = 0;
  let colMax = cols - 1;
  let rowMin = 0;
  let rowMax = rows - 1;

  if (!invert) {
    const overlap = intersectBBox(bbox, mask.bbox);
    if (!overlap) {
      throw new Error(
        'The selected crop polygon does not overlap this elevation grid. Select or draw a polygon inside the raster extent.'
      );
    }

    const dx = lonSpan / cols;
    const dy = latSpan / rows;

    colMin = Math.max(0, Math.floor((overlap.minLon - bbox.minLon) / dx));
    colMax = Math.min(cols - 1, Math.ceil((overlap.maxLon - bbox.minLon) / dx) - 1);
    rowMin = Math.max(0, Math.floor((bbox.maxLat - overlap.maxLat) / dy));
    rowMax = Math.min(rows - 1, Math.ceil((bbox.maxLat - overlap.minLat) / dy) - 1);

    // Ensure at least a 1x1 window if polygon sits inside a single cell
    if (colMax < colMin) colMax = colMin;
    if (rowMax < rowMin) rowMax = rowMin;
  }

  const outCols = colMax - colMin + 1;
  const outRows = rowMax - rowMin + 1;
  const outValues = new Float32Array(outCols * outRows);
  outValues.fill(NaN);

  const dx = lonSpan / cols;
  const dy = latSpan / rows;

  let validCells = 0;
  let minM = Infinity;
  let maxM = -Infinity;

  for (let r = 0; r < outRows; r++) {
    const srcR = rowMin + r;
    const lat = bbox.maxLat - (srcR + 0.5) * dy;
    const srcRowOff = srcR * cols;
    const dstRowOff = r * outCols;

    for (let c = 0; c < outCols; c++) {
      const srcC = colMin + c;
      const lon = bbox.minLon + (srcC + 0.5) * dx;
      const inside = pointInCropMask(lon, lat, mask);
      const keep = invert ? !inside : inside;
      if (!keep) continue;

      const v = values[srcRowOff + srcC];
      if (!Number.isFinite(v)) continue;
      outValues[dstRowOff + c] = v;
      validCells++;
      if (v < minM) minM = v;
      if (v > maxM) maxM = v;
    }
  }

  if (validCells === 0) {
    throw new Error(
      invert
        ? 'All valid cells fell inside the cutout polygon, leaving no remaining elevation data.'
        : 'No valid elevation grid cells fell inside the selected crop polygon.'
    );
  }

  const outBBox: BBox = {
    minLon: bbox.minLon + colMin * dx,
    maxLon: bbox.minLon + (colMax + 1) * dx,
    maxLat: bbox.maxLat - rowMin * dy,
    minLat: bbox.maxLat - (rowMax + 1) * dy,
  };

  let outNativeBounds: ElevationGridData['nativeBounds'];
  if (grid.nativeBounds) {
    const nb = grid.nativeBounds;
    const ndx = (nb.maxX - nb.minX) / cols;
    const ndy = (nb.maxY - nb.minY) / rows;
    outNativeBounds = {
      minX: nb.minX + colMin * ndx,
      maxX: nb.minX + (colMax + 1) * ndx,
      maxY: nb.maxY - rowMin * ndy,
      minY: nb.maxY - (rowMax + 1) * ndy,
    };
  }

  return {
    validCells,
    grid: {
      cols: outCols,
      rows: outRows,
      bbox: outBBox,
      nativeBounds: outNativeBounds,
      nativeCrs: grid.nativeCrs,
      values: outValues,
      minM,
      maxM,
      noDataValue: grid.noDataValue,
      source: `${grid.source} (Cropped: ${mask.label})`,
      originalVerticalUnit: grid.originalVerticalUnit,
      georeferenced: grid.georeferenced,
    },
  };
}

function buildMaskPathOnCanvas(
  ctx: CanvasRenderingContext2D,
  mask: CropPolygonMask,
  bbox: BBox,
  width: number,
  height: number
): void {
  const lonSpan = Math.max(1e-12, bbox.maxLon - bbox.minLon);
  const latSpan = Math.max(1e-12, bbox.maxLat - bbox.minLat);

  ctx.beginPath();
  for (const poly of mask.polygons) {
    for (const ring of poly) {
      if (ring.length < 3) continue;
      for (let i = 0; i < ring.length; i++) {
        const px = ((ring[i][0] - bbox.minLon) / lonSpan) * width;
        const py = ((bbox.maxLat - ring[i][1]) / latSpan) * height;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }
  }
}

function loadImageFromBlobUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode cropped raster image.'));
    img.src = url;
  });
}

/**
 * Materialize a tightly cropped, alpha-masked transparent PNG GeoreferencedImageData
 * from an imported RGB GeoTIFF / JPG+JGW / PNG+PGW layer.
 */
export async function cropGeoreferencedImageByPolygon(
  imgData: GeoreferencedImageData,
  mask: CropPolygonMask,
  invert = false
): Promise<GeoreferencedImageData> {
  const { image, width, height, bbox, corners, hasRotation } = imgData;
  if (!image.complete || width < 1 || height < 1) {
    throw new Error('Source image is not loaded yet.');
  }

  const targetBBox = invert ? bbox : intersectBBox(bbox, mask.bbox);
  if (!targetBBox) {
    throw new Error(
      'The selected crop polygon does not overlap this georeferenced image. Select or draw a polygon inside the image extent.'
    );
  }

  const srcLonSpan = Math.max(1e-12, bbox.maxLon - bbox.minLon);
  const srcLatSpan = Math.max(1e-12, bbox.maxLat - bbox.minLat);
  const tgtLonSpan = Math.max(1e-12, targetBBox.maxLon - targetBBox.minLon);
  const tgtLatSpan = Math.max(1e-12, targetBBox.maxLat - targetBBox.minLat);

  // Estimate native pixel dimensions for the cropped region
  const nativeOutW = Math.max(2, Math.round((tgtLonSpan / srcLonSpan) * width));
  const nativeOutH = Math.max(2, Math.round((tgtLatSpan / srcLatSpan) * height));

  // Cap offscreen PNG rasterization at 4096px per axis for smooth browser memory/GPU performance
  const MAX_CROP_DIM = 4096;
  const scale = Math.min(1, MAX_CROP_DIM / Math.max(nativeOutW, nativeOutH));
  const outW = Math.max(2, Math.round(nativeOutW * scale));
  const outH = Math.max(2, Math.round(nativeOutH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for raster cropping.');
  }

  const drawSourceIntoTarget = () => {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (!hasRotation) {
      const sx = ((targetBBox.minLon - bbox.minLon) / srcLonSpan) * width;
      const sy = ((bbox.maxLat - targetBBox.maxLat) / srcLatSpan) * height;
      const sw = (tgtLonSpan / srcLonSpan) * width;
      const sh = (tgtLatSpan / srcLatSpan) * height;
      ctx.drawImage(image, sx, sy, sw, sh, 0, 0, outW, outH);
    } else {
      const toOutPx = (pt: LonLat): [number, number] => [
        ((pt[0] - targetBBox.minLon) / tgtLonSpan) * outW,
        ((targetBBox.maxLat - pt[1]) / tgtLatSpan) * outH,
      ];
      const [tlX, tlY] = toOutPx(corners[0]);
      const [trX, trY] = toOutPx(corners[1]);
      const [blX, blY] = toOutPx(corners[3]);

      ctx.save();
      ctx.setTransform(
        (trX - tlX) / width,
        (trY - tlY) / width,
        (blX - tlX) / height,
        (blY - tlY) / height,
        tlX,
        tlY
      );
      ctx.drawImage(image, 0, 0, width, height);
      ctx.restore();
    }
  };

  if (!invert) {
    ctx.save();
    buildMaskPathOnCanvas(ctx, mask, targetBBox, outW, outH);
    ctx.clip('evenodd');
    drawSourceIntoTarget();
    ctx.restore();
  } else {
    drawSourceIntoTarget();
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    buildMaskPathOnCanvas(ctx, mask, targetBBox, outW, outH);
    ctx.fill('evenodd');
    ctx.restore();
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode cropped PNG image.'))),
      'image/png'
    );
  });

  const imageUrl = URL.createObjectURL(blob);
  const croppedImg = await loadImageFromBlobUrl(imageUrl);

  const outCorners: [LonLat, LonLat, LonLat, LonLat] = [
    [targetBBox.minLon, targetBBox.maxLat],
    [targetBBox.maxLon, targetBBox.maxLat],
    [targetBBox.maxLon, targetBBox.minLat],
    [targetBBox.minLon, targetBBox.minLat],
  ];

  const pixelDegX = tgtLonSpan / outW;
  const pixelDegY = tgtLatSpan / outH;

  return {
    imageUrl,
    image: croppedImg,
    width: outW,
    height: outH,
    bbox: targetBBox,
    corners: outCorners,
    hasRotation: false,
    worldFile: {
      A: pixelDegX,
      D: 0,
      B: 0,
      E: -pixelDegY,
      C: targetBBox.minLon + pixelDegX * 0.5,
      F: targetBBox.maxLat - pixelDegY * 0.5,
      fileName: `${imgData.sourceFileName.replace(/\.[^.]+$/, '')}_cropped.pgw`,
    },
    georeferenced: true,
    sourceFileName: `${imgData.sourceFileName.replace(/\.[^.]+$/, '')}_cropped.png`,
  };
}

/**
 * Crop any raster/imagery layer (DEM, GeoTIFF RGB, JPG+JGW, MBTiles, XYZ/WMS/WMTS,
 * or Terrain Shader) by a polygon mask and return a ready-to-display GISLayer.
 */
export async function cropRasterLayer(
  sourceLayer: GISLayer,
  options: CropRasterOptions
): Promise<CropRasterResult> {
  const { mask, outputMode, invert = false } = options;
  const suffix = invert ? ' (Cutout)' : ' (Cropped)';
  const baseCleanName = sourceLayer.name.replace(/\s*\((Cropped|Cutout)\)\s*$/i, '').trim();
  const outName = options.outputName?.trim() || `${baseCleanName}${suffix}`;

  // Validate overlap for bounded raster layers
  const srcBBox = getRasterLayerBBox(sourceLayer);
  if (srcBBox && !invert) {
    const overlap = intersectBBox(srcBBox, mask.bbox);
    if (!overlap) {
      throw new Error(
        `The selected crop polygon does not overlap "${sourceLayer.name}". Select or draw a polygon inside the raster extent.`
      );
    }
  }

  // Case A: In-place non-destructive crop mask (works on ANY raster layer and is 100% reversible!)
  if (outputMode === 'in-place') {
    const clippedBBox =
      !invert && srcBBox ? intersectBBox(srcBBox, mask.bbox) ?? mask.bbox : srcBBox ?? mask.bbox;
    const prevMeta = sourceLayer.metadata ?? {};
    const uncroppedBoundsJson =
      prevMeta['Uncropped Bounds'] ?? (sourceLayer.bounds ? JSON.stringify(sourceLayer.bounds) : '');

    const updatedLayer: GISLayer = {
      ...sourceLayer,
      visible: true,
      cropMask: mask,
      cropInvert: invert,
      bounds: !invert ? clippedBBox : sourceLayer.bounds,
      metadata: {
        ...prevMeta,
        'Crop Polygon': mask.label,
        'Crop Mode': invert ? 'Cut Out Inside (Inverted)' : 'Keep Inside Polygon',
        ...(uncroppedBoundsJson ? { 'Uncropped Bounds': uncroppedBoundsJson } : {}),
      },
    };

    return {
      layer: updatedLayer,
      zoomBBox: clippedBBox,
      summary: `Cropped "${sourceLayer.name}" in-place using ${mask.label}`,
    };
  }

  // Case B1: New Cropped Elevation Grid (materialized Float32Array DEM layer)
  if (sourceLayer.elevationGrid) {
    const { grid, validCells } = cropElevationGridByPolygon(
      sourceLayer.elevationGrid,
      mask,
      invert
    );
    const demLayer = createDEMLayerFromGrid(
      outName,
      `${sourceLayer.format} (Cropped)`,
      grid,
      sourceLayer.rasterShader?.mode ?? 'hypsometric',
      sourceLayer.group || 'Analysis Outputs',
      {
        'Source Layer': sourceLayer.name,
        'Crop Polygon': mask.label,
        'Crop Mode': invert ? 'Cut Out Inside (Inverted)' : 'Keep Inside Polygon',
        'Valid Cells': validCells.toLocaleString(),
      }
    );
    demLayer.crs = sourceLayer.crs;
    if (sourceLayer.rasterShader) {
      demLayer.rasterShader = {
        ...sourceLayer.rasterShader,
        minElevationM: grid.minM,
        maxElevationM: grid.maxM,
      };
    }
    demLayer.opacity = sourceLayer.opacity;
    demLayer.blendMode = sourceLayer.blendMode;

    return {
      layer: demLayer,
      zoomBBox: grid.bbox,
      summary: `Created cropped DEM "${outName}" (${grid.cols}×${grid.rows}, ${validCells.toLocaleString()} valid cells)`,
    };
  }

  // Case B2: New Cropped Georeferenced Image (materialized alpha-masked transparent PNG)
  if (sourceLayer.georeferencedImage) {
    const croppedImg = await cropGeoreferencedImageByPolygon(
      sourceLayer.georeferencedImage,
      mask,
      invert
    );
    const newLayer: GISLayer = {
      id: `cropped-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: outName,
      kind: 'raster',
      group: sourceLayer.group || 'Imported Rasters',
      visible: true,
      opacity: sourceLayer.opacity,
      blendMode: sourceLayer.blendMode,
      crs: 'EPSG:4326',
      format: 'Cropped PNG + PGW',
      georeferencedImage: croppedImg,
      bounds: croppedImg.bbox,
      metadata: {
        ...(sourceLayer.metadata ?? {}),
        'Source Layer': sourceLayer.name,
        'Crop Polygon': mask.label,
        'Crop Mode': invert ? 'Cut Out Inside (Inverted)' : 'Keep Inside Polygon',
        Dimensions: `${croppedImg.width}×${croppedImg.height} px`,
      },
    };

    return {
      layer: newLayer,
      zoomBBox: croppedImg.bbox,
      summary: `Created cropped raster image "${outName}" (${croppedImg.width}×${croppedImg.height}px)`,
    };
  }

  // Case B3: New Cropped Tiled / Online / MBTiles / Procedural Shader Layer
  // Uses crisp live polygon clipping so tiles remain sharp at every zoom level!
  const clippedBBox =
    !invert && srcBBox ? intersectBBox(srcBBox, mask.bbox) ?? mask.bbox : srcBBox ?? mask.bbox;

  const clonedLayer: GISLayer = {
    ...sourceLayer,
    id: `cropped-raster-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: outName,
    visible: true,
    cropMask: mask,
    cropInvert: invert,
    bounds: !invert ? clippedBBox : sourceLayer.bounds,
    metadata: {
      ...(sourceLayer.metadata ?? {}),
      'Source Layer': sourceLayer.name,
      'Crop Polygon': mask.label,
      'Crop Mode': invert ? 'Cut Out Inside (Inverted)' : 'Keep Inside Polygon',
    },
  };

  return {
    layer: clonedLayer,
    zoomBBox: clippedBBox,
    summary: `Created cropped layer "${outName}" clipped to ${mask.label}`,
  };
}
