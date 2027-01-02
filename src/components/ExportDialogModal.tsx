import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import { AlertTriangle, Compass, Download, Globe, Info, Link2, Package, Pentagon, Unlink2, X } from 'lucide-react';
import type {
  BBox,
  CropPolygonMask,
  GISLayer,
  LonLat,
  UnitsSystem,
  WebProjectManifest,
} from '../gis/types';
import {
  buildWebProjectManifest,
  exportASCIIGridText,
  generateWorldFileText,
  layerToGeoJSON,
  SUPPORTED_FORMATS,
  triggerBrowserDownload,
} from '../gis/formats';
import {
  exportLayersToGeoPackageBlob,
  exportMergedLayersToGeoJSON,
  exportMergedLayersToKMZBlob,
} from '../gis/geopackage';
import {
  estimateMBTilesPyramid,
  exportSingleMBTilesBlob,
  getActiveBasemapMaxNativeZoom,
  MBTILES_AUTO_SPLIT_RECOMMENDED_BYTES,
  MBTILES_LARGE_EXPORT_ADVISORY_TILES,
  MBTILES_MAX_ZOOM,
  MBTILES_MIN_ZOOM,
  MBTILES_SAFE_PART_BYTES,
  type MBTilesExportProgress,
  type MBTilesTileFormat,
} from '../gis/mbtiles';
import { exportLayersToDXFAsync } from '../gis/dxfExporter';
import { BUILTIN_CRS_LIST, lonLatToTilePixel, metersPerPixel, tilePixelToLonLat } from '../gis/crs';
import { getViewportBBox, lonLatToScreen, renderMapScene } from '../gis/mapRenderer';
import { haversineDistanceM } from '../gis/geoprocessing';
import { extractCropMaskOptions } from '../gis/polygonCrop';
import {
  exportTiledJpegRaster,
  MAX_JPEG_DIM,
  type TiledJpegExportProgress,
} from '../gis/streamingJpegExport';

const FT_PER_M = 3.280839895;
const MAX_PNG_DIM = 16_384;
const MAX_PNG_PIXELS = 67_108_864; // ~67 MP safe single-canvas PNG ceiling
const SINGLE_CANVAS_FAST_DIM = 4096;
const SINGLE_CANVAS_FAST_PIXELS = 16_777_216;
const MAX_DEM_DIM = 512;
const DIRECT_DOWNLOAD_BLOB_THRESHOLD = 200 * 1024 * 1024; // 200 MB: stream direct files instead of duplicating in JSZip

export type ExportFormatId =
  | 'kmz'
  | 'gpkg'
  | 'dxf'
  | 'mbtiles'
  | 'geotiff'
  | 'jpg-jgw'
  | 'geojson'
  | 'ascii-dem'
  | 'pdf';
type ResolutionMode = 'pixel-size' | 'dimensions';

interface ExportDialogModalProps {
  projectName: string;
  layers: GISLayer[];
  selectedLayerIds?: Set<string>;
  selectedFeatureIds: Set<string>;
  center: LonLat;
  zoom: number;
  bbox: BBox;
  crs: string;
  units: UnitsSystem;
  isDarkTheme: boolean;
  offlineMode: boolean;
  canvasExportRef: React.MutableRefObject<HTMLCanvasElement | null>;
  initialTab?: 'formats' | 'web';
  initialFormat?: ExportFormatId;
  initialCropMaskId?: string | null;
  onRequestDrawCropPolygon: (currentFormat: ExportFormatId) => void;
  onPreviewInWebViewer: (manifest: WebProjectManifest) => void;
  onClose: () => void;
}

function formatSmartNumber(v: number): string {
  if (!Number.isFinite(v)) return '0';
  if (v >= 100) return Math.round(v).toLocaleString();
  if (v >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function formatInputStep(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '1';
  if (v >= 100) return String(Math.round(v));
  if (v >= 10) return Number(v.toFixed(1)).toString();
  return Number(v.toFixed(2)).toString();
}

export const ExportDialogModal: React.FC<ExportDialogModalProps> = ({
  projectName,
  layers,
  selectedLayerIds,
  selectedFeatureIds,
  center,
  zoom,
  bbox,
  crs,
  units,
  isDarkTheme,
  offlineMode,
  canvasExportRef,
  initialTab = 'formats',
  initialFormat = 'jpg-jgw',
  initialCropMaskId,
  onRequestDrawCropPolygon,
  onPreviewInWebViewer,
  onClose,
}) => {
  const [tab, setTab] = useState<'formats' | 'web'>(initialTab);
  const [format, setFormat] = useState<ExportFormatId>(initialFormat);
  const [resMode, setResMode] = useState<ResolutionMode>('pixel-size');
  const [lockSquare, setLockSquare] = useState<boolean>(true);
  const [transparentOutsideCrop, setTransparentOutsideCrop] = useState<boolean>(true);
  const [jpegQuality, setJpegQuality] = useState<number>(90);
  const [packageRasterAsZip, setPackageRasterAsZip] = useState<boolean>(true);
  const [dxfInclude3D, setDxfInclude3D] = useState<boolean>(true);
  const [dxfIncludeContourLabels, setDxfIncludeContourLabels] = useState<boolean>(false);
  const [dxfIncludeLabels, setDxfIncludeLabels] = useState<boolean>(true);
  const [dxfCrs, setDxfCrs] = useState<string>(crs);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [jpegProgress, setJpegProgress] = useState<TiledJpegExportProgress | null>(null);
  const [dxfProgress, setDxfProgress] = useState<{ percent: number; stage: string } | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const allVectorLayers = useMemo(
    () => layers.filter((l) => l.kind === 'vector' && (l.features?.length ?? 0) > 0),
    [layers]
  );

  const panelSelectedVectorIds = useMemo(() => {
    if (!selectedLayerIds) return [];
    return allVectorLayers.filter((l) => selectedLayerIds.has(l.id)).map((l) => l.id);
  }, [allVectorLayers, selectedLayerIds]);

  const [selectedVectorExportIds, setSelectedVectorExportIds] = useState<Set<string>>(() => {
    if (panelSelectedVectorIds.length >= 2) {
      return new Set(panelSelectedVectorIds);
    }
    const visibleIds = allVectorLayers.filter((l) => l.visible).map((l) => l.id);
    if (visibleIds.length > 0) return new Set(visibleIds);
    return new Set(allVectorLayers.map((l) => l.id));
  });

  const chosenVectorLayers = useMemo(
    () => allVectorLayers.filter((l) => selectedVectorExportIds.has(l.id)),
    [allVectorLayers, selectedVectorExportIds]
  );

  // Zero-copy fast summary so opening Export with 10,000+ contour features is instantaneous
  const vectorExportSummary = useMemo(() => {
    let featureCount = 0;
    const geomTypes = new Set<string>();
    const columns = new Set<string>();
    for (const layer of chosenVectorLayers) {
      const feats = layer.features ?? [];
      featureCount += feats.length;
      if (layer.geometryType) geomTypes.add(layer.geometryType);
      const sampleCap = Math.min(feats.length, 64);
      for (let i = 0; i < sampleCap; i++) {
        const f = feats[i];
        geomTypes.add(f.geometry.type);
        if (f.properties) {
          for (const k of Object.keys(f.properties)) columns.add(k);
        }
      }
    }
    return {
      featureCount,
      geometryTypes: Array.from(geomTypes),
      columnCount: columns.size,
    };
  }, [chosenVectorLayers]);

  const isVectorExportFormat =
    format === 'kmz' || format === 'gpkg' || format === 'geojson' || format === 'dxf';

  // Polygon crop boundary options (selected polygons, polygon layers, individual features)
  const cropMaskOptions = useMemo<CropPolygonMask[]>(
    () => extractCropMaskOptions(layers, selectedFeatureIds),
    [layers, selectedFeatureIds]
  );

  const [selectedCropId, setSelectedCropId] = useState<string>(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      return initialCropMaskId;
    }
    return '';
  });

  useEffect(() => {
    if (initialCropMaskId && cropMaskOptions.some((o) => o.id === initialCropMaskId)) {
      setSelectedCropId(initialCropMaskId);
    }
  }, [initialCropMaskId, cropMaskOptions]);

  const activeCropMask = useMemo<CropPolygonMask | null>(
    () => cropMaskOptions.find((o) => o.id === selectedCropId) ?? null,
    [cropMaskOptions, selectedCropId]
  );

  // MBTiles single-file SQLite pyramid settings (full MBTiles 1.3 spec z0–z22, uncapped)
  const defaultBaseZoom = Math.max(MBTILES_MIN_ZOOM, Math.min(MBTILES_MAX_ZOOM, Math.round(zoom)));
  const [mbtilesMinZoom, setMbtilesMinZoom] = useState<number>(() => Math.max(MBTILES_MIN_ZOOM, defaultBaseZoom - 1));
  const [mbtilesMaxZoom, setMbtilesMaxZoom] = useState<number>(() => defaultBaseZoom);
  const [mbtilesTileFormat, setMbtilesTileFormat] = useState<MBTilesTileFormat>('png');
  const [mbtilesAutoSplit, setMbtilesAutoSplit] = useState<boolean>(true);
  const [mbtilesProgress, setMbtilesProgress] = useState<MBTilesExportProgress | null>(null);

  const unitLabel = units === 'imperial' ? 'ft' : 'm';
  const unitFactor = units === 'imperial' ? FT_PER_M : 1;

  const isRasterFormat = format === 'jpg-jgw' || format === 'geotiff' || format === 'ascii-dem';
  const isCropCapableFormat = isRasterFormat || format === 'mbtiles';
  const isDemFormat = format === 'ascii-dem';
  const effectiveCropMask = isCropCapableFormat ? activeCropMask : null;

  // Exact geographic extent matching either the active crop polygon or the live 2D canvas viewport
  const { exportBBox, viewCssW, viewCssH, extentWUnits, extentHUnits, screenPxSize } = useMemo(() => {
    const canvas = canvasExportRef.current;
    const cssW = Math.max(100, canvas?.clientWidth || canvas?.width || 1100);
    const cssH = Math.max(100, canvas?.clientHeight || canvas?.height || 680);
    const viewportBBox = canvas
      ? getViewportBBox({ center, zoom, width: cssW, height: cssH })
      : bbox;
    const exactBBox = effectiveCropMask ? effectiveCropMask.bbox : viewportBBox;
    const midLon = (exactBBox.minLon + exactBBox.maxLon) / 2;
    const midLat = (exactBBox.minLat + exactBBox.maxLat) / 2;
    const widthM = Math.max(1, haversineDistanceM([exactBBox.minLon, midLat], [exactBBox.maxLon, midLat]));
    const heightM = Math.max(1, haversineDistanceM([midLon, exactBBox.minLat], [midLon, exactBBox.maxLat]));
    const extW = widthM * unitFactor;
    const extH = heightM * unitFactor;
    // Reference screen pixel size at current map zoom so presets stay intuitive when cropped
    const pxSize = Math.max(0.05, metersPerPixel(midLat, zoom) * unitFactor);
    return {
      exportBBox: exactBBox,
      viewCssW: cssW,
      viewCssH: cssH,
      extentWUnits: extW,
      extentHUnits: extH,
      screenPxSize: pxSize,
    };
  }, [canvasExportRef, center, zoom, bbox, unitFactor, effectiveCropMask]);

  // Custom Ground Pixel Size inputs (in project units: ft or m)
  const [pixelSizeXInput, setPixelSizeXInput] = useState<string>(() => formatInputStep(screenPxSize));
  const [pixelSizeYInput, setPixelSizeYInput] = useState<string>(() => formatInputStep(screenPxSize));

  // Custom Pixel Dimensions inputs (W x H px)
  const [dimWInput, setDimWInput] = useState<string>(() => String(Math.round(viewCssW)));
  const [dimHInput, setDimHInput] = useState<string>(() => String(Math.round(viewCssH)));

  // Re-sync sensible defaults when switching project unit system
  useEffect(() => {
    const def = formatInputStep(screenPxSize);
    setPixelSizeXInput(def);
    setPixelSizeYInput(def);
  }, [units, screenPxSize]);

  const mbtilesEstimate = useMemo(
    () => estimateMBTilesPyramid(exportBBox, mbtilesMinZoom, mbtilesMaxZoom, mbtilesTileFormat),
    [exportBBox, mbtilesMinZoom, mbtilesMaxZoom, mbtilesTileFormat]
  );

  const mbtilesEstSizeLabel = useMemo(() => {
    const b = mbtilesEstimate.estimatedBytes;
    if (b >= 1024 * 1024 * 1024) return `~${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (b >= 1024 * 1024) return `~${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `~${Math.max(1, Math.round(b / 1024))} KB`;
  }, [mbtilesEstimate.estimatedBytes]);

  const mbtilesMaxZoomPixelSize = useMemo(
    () => metersPerPixel((exportBBox.minLat + exportBBox.maxLat) / 2, mbtilesMaxZoom) * unitFactor,
    [exportBBox, mbtilesMaxZoom, unitFactor]
  );

  const activeBasemapNativeInfo = useMemo(() => getActiveBasemapMaxNativeZoom(layers), [layers]);
  const mbtilesNeedsSplit = mbtilesEstimate.estimatedBytes >= MBTILES_AUTO_SPLIT_RECOMMENDED_BYTES;

  const usePngAlphaForRaster = Boolean(
    (format === 'jpg-jgw' || format === 'geotiff') && effectiveCropMask && transparentOutsideCrop
  );

  // Compute exact requested & clamped output pixel dimensions + effective ground pixel size.
  // JPG + JGW supports the full JPEG specification maximum (65,535 × 65,535 px) via strip streaming!
  const resolutionPlan = useMemo(() => {
    const maxDim = isDemFormat
      ? MAX_DEM_DIM
      : usePngAlphaForRaster
        ? MAX_PNG_DIM
        : MAX_JPEG_DIM;
    const maxPixels = isDemFormat
      ? MAX_DEM_DIM * MAX_DEM_DIM
      : usePngAlphaForRaster
        ? MAX_PNG_PIXELS
        : MAX_JPEG_DIM * MAX_JPEG_DIM;

    let reqW = viewCssW;
    let reqH = viewCssH;

    if (resMode === 'pixel-size') {
      const pxX = Math.max(0.001, Number(pixelSizeXInput) || screenPxSize);
      const pxY = Math.max(0.001, Number(lockSquare ? pixelSizeXInput : pixelSizeYInput) || pxX);
      reqW = Math.max(2, Math.round(extentWUnits / pxX));
      reqH = Math.max(2, Math.round(extentHUnits / pxY));
    } else {
      reqW = Math.max(2, Math.round(Number(dimWInput) || viewCssW));
      reqH = Math.max(2, Math.round(Number(dimHInput) || viewCssH));
    }

    let outW = reqW;
    let outH = reqH;
    let clamped = false;

    if (outW > maxDim || outH > maxDim) {
      const s = maxDim / Math.max(outW, outH);
      outW = Math.max(2, Math.min(maxDim, Math.round(outW * s)));
      outH = Math.max(2, Math.min(maxDim, Math.round(outH * s)));
      clamped = true;
    }
    if (outW * outH > maxPixels) {
      const s = Math.sqrt(maxPixels / (outW * outH));
      outW = Math.max(2, Math.min(maxDim, Math.round(outW * s)));
      outH = Math.max(2, Math.min(maxDim, Math.round(outH * s)));
      clamped = true;
    }

    const effPxX = extentWUnits / outW;
    const effPxY = extentHUnits / outH;
    const usesStreamingEncoder =
      !isDemFormat &&
      !usePngAlphaForRaster &&
      (outW > SINGLE_CANVAS_FAST_DIM ||
        outH > SINGLE_CANVAS_FAST_DIM ||
        outW * outH > SINGLE_CANVAS_FAST_PIXELS);

    return {
      reqW,
      reqH,
      outW,
      outH,
      clamped,
      maxDim,
      effPxX,
      effPxY,
      effMetersX: effPxX / unitFactor,
      effMetersY: effPxY / unitFactor,
      usesStreamingEncoder,
      megapixels: (outW * outH) / 1_000_000,
    };
  }, [
    isDemFormat,
    usePngAlphaForRaster,
    resMode,
    pixelSizeXInput,
    pixelSizeYInput,
    lockSquare,
    dimWInput,
    dimHInput,
    extentWUnits,
    extentHUnits,
    viewCssW,
    viewCssH,
    screenPxSize,
    unitFactor,
  ]);

  const handlePixelSizeXChange = (val: string) => {
    setPixelSizeXInput(val);
    if (lockSquare) setPixelSizeYInput(val);
  };

  const handlePixelSizeYChange = (val: string) => {
    setPixelSizeYInput(val);
    if (lockSquare) setPixelSizeXInput(val);
  };

  const handleDimWChange = (val: string) => {
    setDimWInput(val);
    if (lockSquare) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        setDimHInput(String(Math.max(2, Math.round(n * (extentHUnits / extentWUnits)))));
      }
    }
  };

  const handleDimHChange = (val: string) => {
    setDimHInput(val);
    if (lockSquare) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        setDimWInput(String(Math.max(2, Math.round(n * (extentWUnits / extentHUnits)))));
      }
    }
  };

  const applyPixelSizePreset = (sizeInUnits: number) => {
    setResMode('pixel-size');
    const txt = formatInputStep(sizeInUnits);
    setPixelSizeXInput(txt);
    setPixelSizeYInput(txt);
  };

  const applyDimPreset = (targetLongSide: number) => {
    setResMode('dimensions');
    if (extentWUnits >= extentHUnits) {
      setDimWInput(String(targetLongSide));
      setDimHInput(String(Math.max(2, Math.round(targetLongSide * (extentHUnits / extentWUnits)))));
    } else {
      setDimHInput(String(targetLongSide));
      setDimWInput(String(Math.max(2, Math.round(targetLongSide * (extentWUnits / extentHUnits)))));
    }
  };

  const pixelPresets =
    units === 'imperial' ? [0.5, 1, 2, 5, 10, 25] : [0.25, 0.5, 1, 2, 5, 10];

  const safeSlug = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'topopress-project';
  const manifest = buildWebProjectManifest(projectName, crs, center, zoom, exportBBox, layers);

  /**
   * Render the active map layers onto an offscreen canvas at the exact requested custom pixel dimensions,
   * aligned strictly to exportBBox (and optionally clipped cleanly to the active crop polygon boundary).
   */
  const renderCustomResolutionRaster = async (
    outW: number,
    outH: number,
    cropMask: CropPolygonMask | null,
    useTransparentOutside: boolean
  ): Promise<HTMLCanvasElement> => {
    // Compute exact Web Mercator zoom & center covering exportBBox edge-to-edge
    const nw0 = lonLatToTilePixel(exportBBox.minLon, exportBBox.maxLat, 0);
    const se0 = lonLatToTilePixel(exportBBox.maxLon, exportBBox.minLat, 0);
    const mercSpanX = Math.max(1e-9, se0.x - nw0.x);
    const mercSpanY = Math.max(1e-9, se0.y - nw0.y);
    const mercAspect = mercSpanY / mercSpanX;

    const renderW = Math.min(MAX_PNG_DIM, outW);
    const clampedIsoH = Math.max(2, Math.min(MAX_PNG_DIM, Math.round(renderW * mercAspect)));
    const exportZoom = Math.max(2, Math.log2(renderW / mercSpanX));
    const exportCenter = tilePixelToLonLat((nw0.x + se0.x) / 2, (nw0.y + se0.y) / 2, 0);
    const renderVp = { center: exportCenter, zoom: exportZoom, width: renderW, height: clampedIsoH };

    const renderCanvas = document.createElement('canvas');
    renderCanvas.width = renderW;
    renderCanvas.height = clampedIsoH;
    const rCtx = renderCanvas.getContext('2d');

    if (rCtx) {
      // Kick off tile requests for the target export resolution & wait briefly for tiles to load
      await new Promise<void>((resolve) => {
        let settled = false;
        let idleTimer: number | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (idleTimer !== null) window.clearTimeout(idleTimer);
          resolve();
        };
        const bumpIdle = () => {
          if (idleTimer !== null) window.clearTimeout(idleTimer);
          idleTimer = window.setTimeout(finish, 350);
        };

        renderMapScene(rCtx, {
          layers,
          vp: renderVp,
          crs,
          units,
          isDarkTheme,
          offlineMode,
          showGraticule: false,
          showScaleBar: false,
          showNorthArrow: false,
          onTileLoaded: bumpIdle,
        });

        // Settle quickly if all tiles are already cached, cap total wait at 2.4s
        idleTimer = window.setTimeout(finish, 400);
        window.setTimeout(finish, 2400);
      });

      // Final crisp render pass with loaded tiles + sharp vectors (clipped cleanly if crop polygon is active)
      rCtx.clearRect(0, 0, renderW, clampedIsoH);
      if (cropMask) {
        if (!useTransparentOutside) {
          rCtx.fillStyle = '#ffffff';
          rCtx.fillRect(0, 0, renderW, clampedIsoH);
        }
        rCtx.save();
        rCtx.beginPath();
        for (const poly of cropMask.polygons) {
          for (const ring of poly) {
            if (ring.length < 3) continue;
            ring.forEach((pt, idx) => {
              const [sx, sy] = lonLatToScreen(pt, renderVp);
              if (idx === 0) rCtx.moveTo(sx, sy);
              else rCtx.lineTo(sx, sy);
            });
            rCtx.closePath();
          }
        }
        rCtx.clip('evenodd');
        renderMapScene(rCtx, {
          layers,
          vp: renderVp,
          crs,
          units,
          isDarkTheme,
          offlineMode,
          showGraticule: false,
          showScaleBar: false,
          showNorthArrow: false,
        });
        rCtx.restore();
      } else {
        renderMapScene(rCtx, {
          layers,
          vp: renderVp,
          crs,
          units,
          isDarkTheme,
          offlineMode,
          showGraticule: false,
          showScaleBar: false,
          showNorthArrow: false,
        });
      }
    }

    if (renderW === outW && clampedIsoH === outH) {
      return renderCanvas;
    }

    // Resample cleanly to exact target dimensions (handles non-square X != Y pixel sizes)
    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = outW;
    finalCanvas.height = outH;
    const fCtx = finalCanvas.getContext('2d');
    if (fCtx) {
      fCtx.imageSmoothingEnabled = true;
      fCtx.imageSmoothingQuality = 'high';
      fCtx.drawImage(renderCanvas, 0, 0, outW, outH);
    }
    return finalCanvas;
  };

  const handleExportFormat = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const canvas = canvasExportRef.current;
      if (format === 'geojson') {
        if (chosenVectorLayers.length === 0) {
          setStatus('Select at least one vector layer with features to export.');
          return;
        }
        const res = exportMergedLayersToGeoJSON(chosenVectorLayers, projectName, crs);
        triggerBrowserDownload(
          new Blob([JSON.stringify(res.geojson, null, 2)], { type: 'application/geo+json' }),
          `${safeSlug}.geojson`
        );
        setStatus(
          `Exported ${res.featureCount} features from ${res.layerCount} ${res.layerCount === 1 ? 'layer' : 'layers'} (${res.geometryTypes.join(' + ')}, ${res.fieldCount} merged fields) to ${safeSlug}.geojson`
        );
      } else if (format === 'kmz') {
        if (chosenVectorLayers.length === 0) {
          setStatus('Select at least one vector layer with features to export.');
          return;
        }
        const res = await exportMergedLayersToKMZBlob(chosenVectorLayers, projectName);
        triggerBrowserDownload(res.blob, `${safeSlug}.kmz`);
        setStatus(
          `Exported combined KMZ ${safeSlug}.kmz (${res.featureCount} features · ${res.layerCount} ${res.layerCount === 1 ? 'layer' : 'layers'} · ${res.geometryTypes.join(' + ')} · ${res.fieldCount} merged fields)`
        );
      } else if (format === 'gpkg') {
        if (chosenVectorLayers.length === 0) {
          setStatus('Select at least one vector layer with features to export.');
          return;
        }
        const res = await exportLayersToGeoPackageBlob(chosenVectorLayers, projectName);
        triggerBrowserDownload(res.blob, `${safeSlug}.gpkg`);
        setStatus(
          `Exported OGC GeoPackage ${safeSlug}.gpkg (${res.featureCount} features · ${res.layerCount} ${res.layerCount === 1 ? 'layer' : 'layers'} · ${res.geometryTypes.join(' + ')} · ${res.fieldCount} merged columns)`
        );
      } else if (format === 'dxf') {
        if (chosenVectorLayers.length === 0) {
          setStatus('Select at least one vector or contour layer with features to export.');
          return;
        }
        setDxfProgress({ percent: 2, stage: 'Scanning layers & bounds...' });
        const res = await exportLayersToDXFAsync(chosenVectorLayers, {
          crs: dxfCrs,
          units,
          include3DElevation: dxfInclude3D,
          includeLabels: dxfIncludeLabels,
          includeContourLabels: dxfIncludeContourLabels,
          onProgress: (p) => setDxfProgress(p),
        });
        const sizeLabel =
          res.byteLength >= 1024 * 1024
            ? `${(res.byteLength / (1024 * 1024)).toFixed(1)} MB`
            : `${Math.max(1, Math.round(res.byteLength / 1024))} KB`;
        triggerBrowserDownload(res.blob, `${safeSlug}.dxf`);
        setStatus(
          `Exported AutoCAD DXF ${safeSlug}.dxf (${sizeLabel} · ${res.entityCount.toLocaleString()} CAD entities across ${res.cadLayerNames.length} CAD layers · ${res.crs}${dxfInclude3D ? ` · 3D Z (${res.zUnit})` : ' · 2D'}${!dxfIncludeContourLabels ? ' · Contour labels off' : ''})`
        );
      } else if (format === 'jpg-jgw' || format === 'geotiff') {
        const { outW, outH, effPxX, effPxY, effMetersX, effMetersY, usesStreamingEncoder } =
          resolutionPlan;
        const usePngAlpha = Boolean(effectiveCropMask && transparentOutsideCrop);
        const worldText = generateWorldFileText(outW, outH, exportBBox);
        const prjText =
          `GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]`;
        const imgExt = usePngAlpha ? 'png' : 'jpg';
        const worldExt = usePngAlpha ? 'pgw' : 'jgw';

        let imageBlob: Blob;

        if (!usePngAlpha && usesStreamingEncoder) {
          const abortCtrl = new AbortController();
          exportAbortRef.current = abortCtrl;
          imageBlob = await exportTiledJpegRaster({
            outW,
            outH,
            exportBBox,
            layers,
            crs,
            units,
            isDarkTheme,
            offlineMode,
            cropMask: effectiveCropMask,
            quality: jpegQuality,
            signal: abortCtrl.signal,
            onProgress: (p) => setJpegProgress(p),
          });
        } else {
          const rendered = await renderCustomResolutionRaster(
            outW,
            outH,
            effectiveCropMask,
            usePngAlpha
          );
          imageBlob = await new Promise<Blob>((resolve, reject) => {
            rendered.toBlob(
              (b) => (b ? resolve(b) : reject(new Error('Failed to encode raster image.'))),
              usePngAlpha ? 'image/png' : 'image/jpeg',
              usePngAlpha ? undefined : jpegQuality / 100
            );
          });
        }

        const sizeMb =
          imageBlob.size >= 1024 * 1024
            ? `${(imageBlob.size / (1024 * 1024)).toFixed(1)} MB`
            : `${Math.max(1, Math.round(imageBlob.size / 1024))} KB`;

        const forceDirect =
          !packageRasterAsZip ||
          (format === 'jpg-jgw' && imageBlob.size > DIRECT_DOWNLOAD_BLOB_THRESHOLD);

        if (forceDirect && format === 'jpg-jgw') {
          triggerBrowserDownload(imageBlob, `${safeSlug}.${imgExt}`);
          await new Promise((r) => setTimeout(r, 180));
          triggerBrowserDownload(
            new Blob([worldText], { type: 'text/plain;charset=utf-8' }),
            `${safeSlug}.${worldExt}`
          );
          await new Promise((r) => setTimeout(r, 180));
          triggerBrowserDownload(
            new Blob([prjText], { type: 'text/plain;charset=utf-8' }),
            `${safeSlug}.prj`
          );
          const cropNote = effectiveCropMask ? ` · cropped to "${effectiveCropMask.label}"` : '';
          setStatus(
            `Exported ${safeSlug}.${imgExt} (${sizeMb}) + .${worldExt} + .prj (${outW.toLocaleString()}×${outH.toLocaleString()} px · ${formatSmartNumber(effPxX)} ${unitLabel} × ${formatSmartNumber(effPxY)} ${unitLabel}/px${cropNote})`
          );
        } else {
          const zip = new JSZip();
          zip.file(`${safeSlug}.${imgExt}`, imageBlob, { compression: 'STORE' });
          zip.file(`${safeSlug}.${worldExt}`, worldText);
          zip.file(`${safeSlug}.prj`, prjText);
          if (format === 'geotiff') {
            zip.file(
              'geotiff-metadata.json',
              JSON.stringify(
                {
                  crs,
                  bbox: exportBBox,
                  widthPx: outW,
                  heightPx: outH,
                  pixelSizeX: Number(effPxX.toFixed(4)),
                  pixelSizeY: Number(effPxY.toFixed(4)),
                  units: unitLabel,
                  pixelSizeMetersX: Number(effMetersX.toFixed(4)),
                  pixelSizeMetersY: Number(effMetersY.toFixed(4)),
                  croppedTo: effectiveCropMask?.label ?? null,
                  transparentNoData: usePngAlpha,
                  jpegQuality: usePngAlpha ? null : jpegQuality,
                  adapter: 'GDAL/COG Ready',
                },
                null,
                2
              )
            );
          }
          const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
          triggerBrowserDownload(blob, `${safeSlug}-${format}.zip`);
          const cropNote = effectiveCropMask ? ` · cropped to "${effectiveCropMask.label}"` : '';
          setStatus(
            `Exported georeferenced ${imgExt.toUpperCase()} (${sizeMb}) + .${worldExt} + .prj (${outW.toLocaleString()}×${outH.toLocaleString()} px · ${formatSmartNumber(effPxX)} ${unitLabel} × ${formatSmartNumber(effPxY)} ${unitLabel}/px${cropNote})`
          );
        }
      } else if (format === 'mbtiles') {
        const controller = new AbortController();
        exportAbortRef.current = controller;
        setMbtilesProgress({
          done: 0,
          total: mbtilesEstimate.totalTiles,
          z: mbtilesMinZoom,
          stage: `Loading & verifying tiles (z${mbtilesMinZoom})...`,
          loadedSourceTiles: 0,
          retriedSourceTiles: 0,
          failedSourceTiles: 0,
          bytesWritten: 0,
          tilesPerSec: 0,
          etaSec: null,
          partIndex: 1,
          skippedOutsideCrop: 0,
        });
        const useSplit = mbtilesAutoSplit && mbtilesNeedsSplit;
        const result = await exportSingleMBTilesBlob({
          projectName,
          bbox: exportBBox,
          minZoom: mbtilesMinZoom,
          maxZoom: mbtilesMaxZoom,
          tileFormat: mbtilesTileFormat,
          layers,
          crs,
          units,
          isDarkTheme,
          offlineMode,
          cropPolygon: effectiveCropMask,
          signal: controller.signal,
          maxPartBytes: useSplit ? MBTILES_SAFE_PART_BYTES : undefined,
          onPartReady: useSplit
            ? (part) => {
                const suffix = `_part${String(part.partIndex).padStart(2, '0')}`;
                triggerBrowserDownload(part.blob, `${safeSlug}${suffix}.mbtiles`);
              }
            : undefined,
          onProgress: (prog) => setMbtilesProgress(prog),
        });
        if (!useSplit) {
          triggerBrowserDownload(result.blob, `${safeSlug}.mbtiles`);
        }
        const totalSizeLabel =
          result.totalBytes >= 1024 * 1024 * 1024
            ? `${(result.totalBytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
            : result.totalBytes >= 1024 * 1024
              ? `${(result.totalBytes / (1024 * 1024)).toFixed(2)} MB`
              : `${Math.max(1, Math.round(result.totalBytes / 1024))} KB`;
        const cropNote = effectiveCropMask
          ? ` · cropped to "${effectiveCropMask.label}"${
              result.skippedOutsideCrop > 0
                ? ` (${result.skippedOutsideCrop.toLocaleString()} exterior tiles skipped)`
                : ''
            }`
          : '';
        const verifyNote =
          result.failedSourceTiles > 0
            ? ` · ${result.loadedSourceTiles.toLocaleString()} tiles verified (${result.failedSourceTiles} fallback)`
            : result.loadedSourceTiles > 0
              ? ` · 100% source tiles verified (${result.loadedSourceTiles.toLocaleString()})`
              : '';
        const partNote =
          result.partCount > 1 ? ` across ${result.partCount} safe .mbtiles parts` : '';
        setStatus(
          `Exported SQLite MBTiles ${safeSlug}.mbtiles${partNote} (${result.tileCount.toLocaleString()} ${mbtilesTileFormat.toUpperCase()} tiles · z${result.minZoom}–z${result.maxZoom} · ${totalSizeLabel}${verifyNote}${cropNote})`
        );
      } else if (format === 'ascii-dem') {
        const { outW, outH, effPxX, effPxY } = resolutionPlan;
        const asc = await exportASCIIGridText(
          exportBBox,
          outW,
          outH,
          offlineMode,
          effectiveCropMask
        );
        triggerBrowserDownload(new Blob([asc], { type: 'text/plain;charset=utf-8' }), `${safeSlug}-3dep.asc`);
        const cropNote = effectiveCropMask ? ` · cropped to "${effectiveCropMask.label}"` : '';
        setStatus(
          `Exported 3DEP ESRI ASCII Grid DEM (${outW}×${outH} cells · ${formatSmartNumber(effPxX)} ${unitLabel} × ${formatSmartNumber(effPxY)} ${unitLabel}/cell${cropNote})`
        );
      } else if (format === 'pdf') {
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'letter' });
        if (canvas) {
          pdf.addImage(canvas.toDataURL('image/png', 1.0), 'PNG', 10, 14, 259, 185);
        }
        pdf.setFontSize(11);
        pdf.text(`${projectName} · ${crs}`, 10, 10);
        pdf.save(`${safeSlug}-map.pdf`);
        setStatus(`Exported PDF map sheet (${safeSlug}-map.pdf)`);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus('Export cancelled.');
      } else {
        setStatus(`Export error: ${err instanceof Error ? err.message : 'Unable to complete export'}`);
      }
    } finally {
      exportAbortRef.current = null;
      setJpegProgress(null);
      setDxfProgress(null);
      setMbtilesProgress(null);
      setBusy(false);
    }
  };

  const handleDownloadWebManifestOnly = () => {
    triggerBrowserDownload(
      new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
      `${safeSlug}.topopress.json`
    );
    setStatus(`Saved single-file web manifest (${safeSlug}.topopress.json) — upload to Dropbox & share link!`);
  };

  const handleDownloadWebZip = async () => {
    setBusy(true);
    try {
      const zip = new JSZip();
      zip.file('project.topopress.json', JSON.stringify(manifest, null, 2));
      layers
        .filter((l) => l.kind === 'vector')
        .forEach((l) => {
          zip.file(`assets/${l.id}.geojson`, JSON.stringify(layerToGeoJSON(l), null, 2));
        });
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      triggerBrowserDownload(blob, `${safeSlug}-web-package.zip`);
      setStatus(`Packaged web manifest + ${manifest.layers.length} GeoJSON asset files.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-2xl max-h-[92vh] rounded-md bg-white dark:bg-[#151c27] border border-slate-300 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 py-3 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#1a2230] shrink-0">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-emerald-500" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              High-Resolution Export & Save Project for Web
            </h2>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 pt-3 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800 text-xs shrink-0">
          <button
            type="button"
            onClick={() => setTab('formats')}
            className={`pb-2 px-2 font-semibold border-b-2 ${
              tab === 'formats'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            GIS Format Adapters
          </button>
          <button
            type="button"
            onClick={() => setTab('web')}
            className={`pb-2 px-2 font-semibold border-b-2 flex items-center gap-1.5 ${
              tab === 'web'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Save Project for Web (GitHub Pages + Dropbox)</span>
          </button>
        </div>

        {tab === 'formats' ? (
          <div className="p-4 space-y-4 text-xs overflow-y-auto">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(
                [
                  { id: 'jpg-jgw', title: 'JPG + JGW World File', sub: 'Georeferenced raster + .prj' },
                  { id: 'geotiff', title: 'GeoTIFF / COG Bundle', sub: 'GDAL-ready georef metadata' },
                  { id: 'kmz', title: 'Google Earth KMZ (.kmz)', sub: 'Combined layers & merged schema' },
                  { id: 'gpkg', title: 'OGC GeoPackage (.gpkg)', sub: 'Mixed geometries + merged SQLite' },
                  { id: 'dxf', title: 'AutoCAD DXF (.dxf)', sub: '3D CAD vectors, contours & labels' },
                  { id: 'mbtiles', title: 'MBTiles (.mbtiles)', sub: 'Single SQLite 3 tile archive' },
                  { id: 'geojson', title: 'GeoJSON (RFC 7946)', sub: 'Combined vector layers' },
                  { id: 'ascii-dem', title: 'ESRI ASCII DEM (.asc)', sub: '3DEP elevation grid' },
                  { id: 'pdf', title: 'Quick Map PDF', sub: 'Direct viewport PDF sheet' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFormat(opt.id)}
                  className={`p-2.5 rounded border text-left transition-colors ${
                    format === opt.id
                      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40'
                      : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="font-semibold text-slate-900 dark:text-slate-100">{opt.title}</div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">{opt.sub}</div>
                </button>
              ))}
            </div>

            {isVectorExportFormat && (
              <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      Vector Layers to Combine into One File
                    </div>
                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                      Mixes Points, Lines &amp; Polygons and automatically merges differing Key-Value attribute tables.
                    </div>
                  </div>
                  <div className="flex items-center gap-1 text-[10.5px]">
                    {panelSelectedVectorIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedVectorExportIds(new Set(panelSelectedVectorIds))}
                        className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                      >
                        Panel Selection ({panelSelectedVectorIds.length})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedVectorExportIds(
                          new Set(allVectorLayers.filter((l) => l.visible).map((l) => l.id))
                        )
                      }
                      className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    >
                      Visible
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedVectorExportIds(new Set(allVectorLayers.map((l) => l.id)))
                      }
                      className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                    >
                      All ({allVectorLayers.length})
                    </button>
                  </div>
                </div>

                {allVectorLayers.length === 0 ? (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 py-2">
                    No vector layers loaded in this project yet.
                  </div>
                ) : (
                  <div className="max-h-36 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                    {allVectorLayers.map((l) => {
                      const checked = selectedVectorExportIds.has(l.id);
                      const swatch = l.symbology?.strokeColor ?? '#10b981';
                      return (
                        <label
                          key={l.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSelectedVectorExportIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(l.id);
                                  else next.delete(l.id);
                                  return next;
                                });
                              }}
                              className="accent-emerald-600 shrink-0"
                            />
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: swatch }}
                            />
                            <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                              {l.name}
                            </span>
                          </span>
                          <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400 shrink-0">
                            {l.geometryType ?? 'Mixed'} · {l.features?.length ?? 0} feat
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {chosenVectorLayers.length > 0 && (
                  <div className="text-[10.5px] font-mono text-emerald-700 dark:text-emerald-300">
                    Output summary: {chosenVectorLayers.length}{' '}
                    {chosenVectorLayers.length === 1 ? 'layer' : 'layers'} ·{' '}
                    {vectorExportSummary.featureCount.toLocaleString()} features ·{' '}
                    {vectorExportSummary.geometryTypes.join(' + ')} ·{' '}
                    {vectorExportSummary.columnCount} merged attribute{' '}
                    {vectorExportSummary.columnCount === 1 ? 'column' : 'columns'}
                  </div>
                )}

                {format === 'dxf' && (
                  <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                      <label className="space-y-1">
                        <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                          DXF Coordinate System (X / Y)
                        </span>
                        <select
                          value={dxfCrs}
                          onChange={(e) => setDxfCrs(e.target.value)}
                          className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] text-slate-900 dark:text-slate-100"
                        >
                          {BUILTIN_CRS_LIST.map((def) => (
                            <option key={def.code} value={def.code}>
                              {def.code} — {def.name} ({def.units})
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400 pt-3">
                        Contours split automatically into <span className="font-mono">_INDEX</span> and{' '}
                        <span className="font-mono">_INTERMEDIATE</span> / <span className="font-mono">_INT</span>{' '}
                        AutoCAD R12 layers (≤31 chars) with AutoCAD colors.
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-2 pt-0.5">
                      <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dxfInclude3D}
                          onChange={(e) => setDxfInclude3D(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span>
                          Include 3D Z elevations ({units === 'imperial' || dxfCrs === 'EPSG:2284' ? 'ft' : 'm'})
                        </span>
                      </label>
                      <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dxfIncludeContourLabels}
                          onChange={(e) => setDxfIncludeContourLabels(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span>Include contour elevation labels</span>
                      </label>
                      <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dxfIncludeLabels}
                          onChange={(e) => setDxfIncludeLabels(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span>Include other feature TEXT labels</span>
                      </label>
                    </div>
                    {dxfProgress && (
                      <div className="space-y-1 pt-1">
                        <div className="flex items-center justify-between text-[10.5px] font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                          <span>{dxfProgress.stage}</span>
                          <span>{Math.round(dxfProgress.percent)}%</span>
                        </div>
                        <div className="h-1.5 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 transition-all duration-150"
                            style={{ width: `${Math.max(2, Math.min(100, Math.round(dxfProgress.percent)))}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {isCropCapableFormat && (
              <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                    <Pentagon className="w-3.5 h-3.5 text-emerald-500" />
                    Crop Export to Polygon Boundary (Optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => onRequestDrawCropPolygon(format)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/40 bg-emerald-500/10 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <Pentagon className="w-3 h-3" />
                    Draw Crop Polygon on Map
                  </button>
                </div>

                <select
                  value={selectedCropId}
                  onChange={(e) => setSelectedCropId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="">None — Export full current map view</option>
                  {cropMaskOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                {effectiveCropMask ? (
                  <div className="space-y-1.5">
                    <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                      Cropping export extent & pixels strictly inside &ldquo;{effectiveCropMask.label}&rdquo;
                      {format === 'ascii-dem'
                        ? ' (outside cells written as -9999 NoData).'
                        : format === 'mbtiles'
                          ? mbtilesTileFormat === 'png'
                            ? ' (outside pixels transparent in PNG tiles).'
                            : ' (outside pixels masked in JPG tiles).'
                          : '.'}
                    </div>
                    {(format === 'jpg-jgw' || format === 'geotiff') && (
                      <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={transparentOutsideCrop}
                          onChange={(e) => setTransparentOutsideCrop(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span>
                          Make area outside polygon transparent (exports PNG + .pgw world file instead of white-matte JPG)
                        </span>
                      </label>
                    )}
                  </div>
                ) : (
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Pick any loaded polygon layer/feature or draw a crop polygon on the map to export only the area inside it.
                  </div>
                )}
              </div>
            )}

            {isRasterFormat && (
              <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-3">
                {/* Header & Mode Switch */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      Output Raster Resolution ({units === 'imperial' ? 'Imperial · ft' : 'Metric · m'})
                    </div>
                    <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                      Map Extent: {formatSmartNumber(extentWUnits)} {unitLabel} × {formatSmartNumber(extentHUnits)} {unitLabel}
                    </div>
                  </div>
                  <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden text-[11px]">
                    <button
                      type="button"
                      onClick={() => setResMode('pixel-size')}
                      className={`px-2.5 py-1 font-medium transition-colors ${
                        resMode === 'pixel-size'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      Pixel Size ({unitLabel})
                    </button>
                    <button
                      type="button"
                      onClick={() => setResMode('dimensions')}
                      className={`px-2.5 py-1 font-medium border-l border-slate-300 dark:border-slate-700 transition-colors ${
                        resMode === 'dimensions'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      Dimensions (px)
                    </button>
                  </div>
                </div>

                {resMode === 'pixel-size' ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="flex-1 min-w-[120px] space-y-1">
                        <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                          Pixel Width (X · {unitLabel})
                        </span>
                        <div className="relative">
                          <input
                            type="number"
                            min={0.01}
                            step="any"
                            value={pixelSizeXInput}
                            onChange={(e) => handlePixelSizeXChange(e.target.value)}
                            className="w-full pr-8 pl-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                          />
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10.5px] font-mono text-slate-400 pointer-events-none">
                            {unitLabel}
                          </span>
                        </div>
                      </label>

                      <button
                        type="button"
                        onClick={() => {
                          const next = !lockSquare;
                          setLockSquare(next);
                          if (next) setPixelSizeYInput(pixelSizeXInput);
                        }}
                        title={lockSquare ? 'Square pixels locked (X = Y)' : 'Square pixels unlocked (independent X & Y)'}
                        className={`mb-0.5 p-1.5 rounded border transition-colors ${
                          lockSquare
                            ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                            : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-500'
                        }`}
                      >
                        {lockSquare ? <Link2 className="w-3.5 h-3.5" /> : <Unlink2 className="w-3.5 h-3.5" />}
                      </button>

                      <label className="flex-1 min-w-[120px] space-y-1">
                        <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                          Pixel Height (Y · {unitLabel})
                        </span>
                        <div className="relative">
                          <input
                            type="number"
                            min={0.01}
                            step="any"
                            value={lockSquare ? pixelSizeXInput : pixelSizeYInput}
                            onChange={(e) => handlePixelSizeYChange(e.target.value)}
                            className="w-full pr-8 pl-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                          />
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10.5px] font-mono text-slate-400 pointer-events-none">
                            {unitLabel}
                          </span>
                        </div>
                      </label>
                    </div>

                    {/* Quick Ground Pixel Size Presets */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10.5px] text-slate-500 dark:text-slate-400 mr-0.5">Presets:</span>
                      {pixelPresets.map((preset) => {
                        const isActive =
                          Math.abs(Number(pixelSizeXInput) - preset) < 1e-6 &&
                          Math.abs(Number(lockSquare ? pixelSizeXInput : pixelSizeYInput) - preset) < 1e-6;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => applyPixelSizePreset(preset)}
                            className={`px-2 py-0.5 rounded font-mono text-[10.5px] border transition-colors ${
                              isActive
                                ? 'bg-emerald-600 text-white border-emerald-500'
                                : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-500'
                            }`}
                          >
                            {preset}×{preset} {unitLabel}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => applyPixelSizePreset(screenPxSize)}
                        title="Match current screen pixel size"
                        className="px-2 py-0.5 rounded font-mono text-[10.5px] border bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-emerald-500"
                      >
                        Screen ({formatSmartNumber(screenPxSize)} {unitLabel})
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="flex-1 min-w-[120px] space-y-1">
                        <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                          Width ({isDemFormat ? 'cols' : 'px'})
                        </span>
                        <input
                          type="number"
                          min={2}
                          max={resolutionPlan.maxDim}
                          step={1}
                          value={dimWInput}
                          onChange={(e) => handleDimWChange(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                        />
                      </label>

                      <button
                        type="button"
                        onClick={() => setLockSquare((l) => !l)}
                        title={lockSquare ? 'Aspect ratio locked' : 'Aspect ratio unlocked'}
                        className={`mb-0.5 p-1.5 rounded border transition-colors ${
                          lockSquare
                            ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                            : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-500'
                        }`}
                      >
                        {lockSquare ? <Link2 className="w-3.5 h-3.5" /> : <Unlink2 className="w-3.5 h-3.5" />}
                      </button>

                      <label className="flex-1 min-w-[120px] space-y-1">
                        <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                          Height ({isDemFormat ? 'rows' : 'px'})
                        </span>
                        <input
                          type="number"
                          min={2}
                          max={resolutionPlan.maxDim}
                          step={1}
                          value={dimHInput}
                          onChange={(e) => handleDimHChange(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10.5px] text-slate-500 dark:text-slate-400 mr-0.5">Presets:</span>
                      {(isDemFormat
                        ? [64, 128, 256, 512]
                        : usePngAlphaForRaster
                          ? [2048, 4096, 8192, 16384]
                          : [2048, 4096, 8192, 16384, 32768, MAX_JPEG_DIM]
                      ).map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => applyDimPreset(w)}
                          className={`px-2 py-0.5 rounded font-mono text-[10.5px] border transition-colors ${
                            w === MAX_JPEG_DIM
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
                              : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-500'
                          }`}
                        >
                          {w === MAX_JPEG_DIM
                            ? `Max JPG (${MAX_JPEG_DIM.toLocaleString()}px)`
                            : `${w.toLocaleString()} ${isDemFormat ? 'cols' : 'px'}`}
                        </button>
                      ))}
                      {!isDemFormat && (
                        <button
                          type="button"
                          onClick={() => applyDimPreset(Math.round(viewCssW))}
                          className="px-2 py-0.5 rounded font-mono text-[10.5px] border bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-emerald-500"
                        >
                          Screen ({Math.round(viewCssW)}px)
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* JPEG Quality & Packaging Controls */}
                {!isDemFormat && !usePngAlphaForRaster && (
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-[11px]">
                    <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                      <span className="font-medium">JPEG Quality:</span>
                      <input
                        type="range"
                        min={60}
                        max={98}
                        step={1}
                        value={jpegQuality}
                        onChange={(e) => setJpegQuality(Number(e.target.value))}
                        className="w-24 accent-emerald-600"
                      />
                      <span className="font-mono tabular-nums w-8 text-right font-semibold">
                        {jpegQuality}%
                      </span>
                    </label>
                    {format === 'jpg-jgw' && (
                      <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={packageRasterAsZip}
                          onChange={(e) => setPackageRasterAsZip(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span>Bundle into .zip (uncheck for direct .jpg + .jgw + .prj files)</span>
                      </label>
                    )}
                  </div>
                )}

                {/* Live Computed Output Summary */}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                  <span className="text-slate-700 dark:text-slate-200">
                    Output:{' '}
                    <strong className="text-emerald-600 dark:text-emerald-400">
                      {resolutionPlan.outW.toLocaleString()} × {resolutionPlan.outH.toLocaleString()}{' '}
                      {isDemFormat ? 'cells' : 'px'}
                    </strong>
                    {!isDemFormat && (
                      <span className="text-slate-500 dark:text-slate-400">
                        {' '}
                        (
                        {resolutionPlan.megapixels >= 100
                          ? `${Math.round(resolutionPlan.megapixels).toLocaleString()} MP`
                          : `${resolutionPlan.megapixels.toFixed(2)} MP`}
                        )
                      </span>
                    )}
                  </span>
                  <span className="text-slate-600 dark:text-slate-300">
                    Pixel Size:{' '}
                    <strong>
                      {formatSmartNumber(resolutionPlan.effPxX)} {unitLabel} ×{' '}
                      {formatSmartNumber(resolutionPlan.effPxY)} {unitLabel}
                    </strong>
                  </span>
                </div>

                {!isDemFormat && resolutionPlan.usesStreamingEncoder && !resolutionPlan.clamped && (
                  <div className="flex items-start gap-2 p-2 rounded bg-sky-50 dark:bg-sky-950/35 border border-sky-300/70 dark:border-sky-800/80 text-[11px] text-sky-900 dark:text-sky-200">
                    <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-sky-500" />
                    <span>
                      Using streaming tiled JPEG encoder (supports up to full{' '}
                      <strong>65,535 × 65,535 px</strong> JPEG format limit without hitting browser canvas limits).
                      {resolutionPlan.megapixels >= 150
                        ? ' Large exports stream strip-by-strip and may take a minute or more — you can cancel anytime.'
                        : ''}
                    </span>
                  </div>
                )}

                {resolutionPlan.clamped && (
                  <div className="flex items-start gap-2 p-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
                    <span>
                      Requested {resolutionPlan.reqW.toLocaleString()}×{resolutionPlan.reqH.toLocaleString()}{' '}
                      exceeds the{' '}
                      {isDemFormat
                        ? `${MAX_DEM_DIM}×${MAX_DEM_DIM} DEM grid`
                        : usePngAlphaForRaster
                          ? `${MAX_PNG_DIM.toLocaleString()}px / 67 MP transparent PNG`
                          : `${MAX_JPEG_DIM.toLocaleString()}×${MAX_JPEG_DIM.toLocaleString()} px JPEG specification`}{' '}
                      maximum and was scaled to{' '}
                      <strong>
                        {resolutionPlan.outW.toLocaleString()}×{resolutionPlan.outH.toLocaleString()}
                      </strong>{' '}
                      ({formatSmartNumber(resolutionPlan.effPxX)}×{formatSmartNumber(resolutionPlan.effPxY)} {unitLabel}).
                      {usePngAlphaForRaster
                        ? ' Uncheck transparent polygon background above to export JPG + JGW up to 65,535 × 65,535 px.'
                        : ''}
                    </span>
                  </div>
                )}

                {jpegProgress && (
                  <div className="space-y-1 pt-1">
                    <div className="flex items-center justify-between text-[10.5px] font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                      <span>
                        {jpegProgress.phase === 'finalizing'
                          ? 'Finalizing JPEG & packaging...'
                          : jpegProgress.phase === 'encoding'
                            ? `Encoding JPEG strip ${jpegProgress.stripsDone} / ${jpegProgress.totalStrips}...`
                            : `Rendering tile ${jpegProgress.tilesDone} / ${jpegProgress.totalTiles} (strip ${Math.min(jpegProgress.stripsDone + 1, jpegProgress.totalStrips)}/${jpegProgress.totalStrips})...`}
                      </span>
                      <span>
                        {jpegProgress.percent}% ·{' '}
                        {jpegProgress.compressedBytes >= 1024 * 1024
                          ? `${(jpegProgress.compressedBytes / (1024 * 1024)).toFixed(1)} MB`
                          : `${Math.max(1, Math.round(jpegProgress.compressedBytes / 1024))} KB`}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-150"
                        style={{ width: `${Math.min(100, jpegProgress.percent)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {format === 'mbtiles' && (
              <div className="p-3 rounded bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      MBTiles 1.3 Single-File SQLite Pyramid (.mbtiles)
                    </div>
                    <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                      Map Extent: {formatSmartNumber(extentWUnits)} {unitLabel} × {formatSmartNumber(extentHUnits)} {unitLabel}
                    </div>
                  </div>
                  <div className="inline-flex rounded border border-slate-300 dark:border-slate-700 overflow-hidden text-[11px]">
                    {(['png', 'jpg'] as const).map((tf) => (
                      <button
                        key={tf}
                        type="button"
                        onClick={() => setMbtilesTileFormat(tf)}
                        className={`px-2.5 py-1 font-medium uppercase transition-colors ${
                          tf === 'jpg' ? 'border-l border-slate-300 dark:border-slate-700' : ''
                        } ${
                          mbtilesTileFormat === tf
                            ? 'bg-emerald-600 text-white'
                            : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                        }`}
                      >
                        {tf === 'png' ? 'PNG (Crisp)' : 'JPG (Compact)'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                      Min Zoom Level (z{MBTILES_MIN_ZOOM}–z{MBTILES_MAX_ZOOM})
                    </span>
                    <input
                      type="number"
                      min={MBTILES_MIN_ZOOM}
                      max={MBTILES_MAX_ZOOM}
                      value={mbtilesMinZoom}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        const v = Math.max(
                          MBTILES_MIN_ZOOM,
                          Math.min(MBTILES_MAX_ZOOM, Number.isFinite(raw) ? Math.round(raw) : 0)
                        );
                        setMbtilesMinZoom(v);
                        if (v > mbtilesMaxZoom) setMbtilesMaxZoom(v);
                      }}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400">
                      Max Zoom Level (z{MBTILES_MIN_ZOOM}–z{MBTILES_MAX_ZOOM})
                    </span>
                    <input
                      type="number"
                      min={MBTILES_MIN_ZOOM}
                      max={MBTILES_MAX_ZOOM}
                      value={mbtilesMaxZoom}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        const v = Math.max(
                          MBTILES_MIN_ZOOM,
                          Math.min(MBTILES_MAX_ZOOM, Number.isFinite(raw) ? Math.round(raw) : 0)
                        );
                        setMbtilesMaxZoom(v);
                        if (v < mbtilesMinZoom) setMbtilesMinZoom(v);
                      }}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10.5px] text-slate-500 dark:text-slate-400 mr-0.5">Presets:</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMbtilesMinZoom(defaultBaseZoom);
                      setMbtilesMaxZoom(defaultBaseZoom);
                    }}
                    className="px-2 py-0.5 rounded font-mono text-[10.5px] border bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-500"
                  >
                    Current (z{defaultBaseZoom})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMbtilesMinZoom(Math.max(MBTILES_MIN_ZOOM, defaultBaseZoom - 2));
                      setMbtilesMaxZoom(defaultBaseZoom);
                    }}
                    className="px-2 py-0.5 rounded font-mono text-[10.5px] border bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-500"
                  >
                    Overview (z{Math.max(MBTILES_MIN_ZOOM, defaultBaseZoom - 2)}–z{defaultBaseZoom})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMbtilesMinZoom(Math.max(MBTILES_MIN_ZOOM, defaultBaseZoom - 1));
                      setMbtilesMaxZoom(Math.min(MBTILES_MAX_ZOOM, defaultBaseZoom + 2));
                    }}
                    className="px-2 py-0.5 rounded font-mono text-[10.5px] border bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-500"
                  >
                    High-Detail (z{Math.max(MBTILES_MIN_ZOOM, defaultBaseZoom - 1)}–z{Math.min(MBTILES_MAX_ZOOM, defaultBaseZoom + 2)})
                  </button>
                </div>

                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                  <span className="text-slate-700 dark:text-slate-200">
                    Tiles:{' '}
                    <strong className="text-emerald-600 dark:text-emerald-400">
                      {mbtilesEstimate.totalTiles.toLocaleString()}
                    </strong>{' '}
                    <span className="text-slate-500 dark:text-slate-400">
                      (z{mbtilesMinZoom}–z{mbtilesMaxZoom}, {mbtilesEstSizeLabel} est.)
                    </span>
                  </span>
                  <span className="text-slate-600 dark:text-slate-300">
                    Max Zoom Pixel Size:{' '}
                    <strong>
                      {formatSmartNumber(mbtilesMaxZoomPixelSize)} {unitLabel}/px
                    </strong>
                  </span>
                </div>

                {activeBasemapNativeInfo &&
                  mbtilesMaxZoom > activeBasemapNativeInfo.maxNativeZoom && (
                    <div className="flex items-start justify-between gap-2 p-2 rounded bg-sky-50 dark:bg-sky-950/40 border border-sky-300 dark:border-sky-800 text-[11px] text-sky-900 dark:text-sky-200">
                      <span>
                        <strong>Over-zoom notice:</strong> Active basemap (
                        {activeBasemapNativeInfo.layerName}) has native tiles up to{' '}
                        <span className="font-mono font-semibold">
                          z{activeBasemapNativeInfo.maxNativeZoom}
                        </span>
                        . Exporting to{' '}
                        <span className="font-mono font-semibold">z{mbtilesMaxZoom}</span> upscales
                        each native tile{' '}
                        {Math.pow(
                          4,
                          mbtilesMaxZoom - activeBasemapNativeInfo.maxNativeZoom
                        ).toLocaleString()}
                        × without adding new basemap detail.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const targetMax = activeBasemapNativeInfo.maxNativeZoom;
                          setMbtilesMaxZoom(targetMax);
                          if (mbtilesMinZoom > targetMax) {
                            setMbtilesMinZoom(Math.max(MBTILES_MIN_ZOOM, targetMax - 2));
                          }
                        }}
                        className="shrink-0 px-2 py-1 rounded font-mono text-[10.5px] font-semibold bg-sky-600 hover:bg-sky-700 text-white"
                      >
                        Match z{activeBasemapNativeInfo.maxNativeZoom}
                      </button>
                    </div>
                  )}

                {mbtilesEstimate.totalTiles >= MBTILES_LARGE_EXPORT_ADVISORY_TILES && (
                  <div className="space-y-2 p-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-200">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
                      <span>
                        Large MBTiles pyramid ({mbtilesEstimate.totalTiles.toLocaleString()} tiles,{' '}
                        {mbtilesEstSizeLabel} est.). Every source tile is strictly verified and
                        retried before packing so no blank or blurry tiles are written.{' '}
                        {mbtilesNeedsSplit
                          ? 'Because browsers cap single in-memory SQLite files around ~1 GB, automatic multi-part splitting is enabled below.'
                          : 'Export runs in verified batches and can be cancelled anytime.'}
                      </span>
                    </div>
                    {mbtilesNeedsSplit && (
                      <label className="flex items-center gap-2 pt-1 border-t border-amber-200 dark:border-amber-800/70 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={mbtilesAutoSplit}
                          onChange={(e) => setMbtilesAutoSplit(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span className="text-[11px] font-medium">
                          Auto-split into safe ~480 MB <span className="font-mono">.mbtiles</span>{' '}
                          parts (recommended for &gt;750 MB exports)
                        </span>
                      </label>
                    )}
                  </div>
                )}

                {mbtilesProgress && (
                  <div className="space-y-1.5 p-2 rounded bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                      <span className="truncate">
                        {mbtilesProgress.stage}
                        {mbtilesProgress.partIndex > 1 ? ` · Part ${mbtilesProgress.partIndex}` : ''}
                      </span>
                      <span className="shrink-0">
                        {mbtilesProgress.done.toLocaleString()} /{' '}
                        {mbtilesProgress.total.toLocaleString()} (
                        {Math.min(
                          100,
                          Math.round(
                            (mbtilesProgress.done / Math.max(1, mbtilesProgress.total)) * 100
                          )
                        )}
                        %)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-150"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              (mbtilesProgress.done / Math.max(1, mbtilesProgress.total)) * 100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[10px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>
                        Packed:{' '}
                        <strong className="text-slate-700 dark:text-slate-200">
                          {mbtilesProgress.bytesWritten >= 1024 * 1024
                            ? `${(mbtilesProgress.bytesWritten / (1024 * 1024)).toFixed(1)} MB`
                            : `${Math.max(1, Math.round(mbtilesProgress.bytesWritten / 1024))} KB`}
                        </strong>
                        {' · '}Verified: {mbtilesProgress.loadedSourceTiles.toLocaleString()}
                        {mbtilesProgress.retriedSourceTiles > 0
                          ? ` · Retried: ${mbtilesProgress.retriedSourceTiles.toLocaleString()}`
                          : ''}
                        {mbtilesProgress.failedSourceTiles > 0
                          ? ` · Fallback: ${mbtilesProgress.failedSourceTiles.toLocaleString()}`
                          : ''}
                      </span>
                      <span>
                        {mbtilesProgress.tilesPerSec > 0
                          ? `${mbtilesProgress.tilesPerSec.toFixed(1)} tiles/s`
                          : 'Warming up...'}
                        {mbtilesProgress.etaSec !== null && mbtilesProgress.etaSec > 1
                          ? ` · ETA ${
                              mbtilesProgress.etaSec >= 3600
                                ? `${Math.floor(mbtilesProgress.etaSec / 3600)}h ${Math.round(
                                    (mbtilesProgress.etaSec % 3600) / 60
                                  )}m`
                                : mbtilesProgress.etaSec >= 60
                                  ? `${Math.floor(mbtilesProgress.etaSec / 60)}m ${Math.round(
                                      mbtilesProgress.etaSec % 60
                                    )}s`
                                  : `${Math.round(mbtilesProgress.etaSec)}s`
                            }`
                          : ''}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
              <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Registered Import/Export Drivers ({SUPPORTED_FORMATS.length})
              </div>
              <div className="max-h-24 overflow-y-auto text-[10.5px] font-mono text-slate-500 dark:text-slate-400 grid grid-cols-2 gap-x-4 gap-y-1">
                {SUPPORTED_FORMATS.map((f) => (
                  <div key={f.id} className="truncate">
                    {f.label} ({f.extensions.join(', ')})
                  </div>
                ))}
              </div>
            </div>

            {status && (
              <div className="p-2.5 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
                {status}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              {busy && exportAbortRef.current ? (
                <button
                  type="button"
                  onClick={() => exportAbortRef.current?.abort()}
                  className="px-3 py-1.5 rounded border border-rose-500/60 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-medium hover:bg-rose-100 dark:hover:bg-rose-900/50"
                >
                  Cancel Export
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700"
                >
                  Close
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={handleExportFormat}
                className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-60"
              >
                {busy
                  ? format === 'mbtiles'
                    ? 'Building .mbtiles...'
                    : dxfProgress
                      ? `Writing DXF (${Math.round(dxfProgress.percent)}%)...`
                      : jpegProgress
                        ? `Encoding JPEG (${jpegProgress.percent}%)...`
                        : 'Rendering & Exporting...'
                  : format === 'mbtiles'
                    ? 'Export .mbtiles'
                    : `Export ${format.toUpperCase()}`}
              </button>
            </div>
          </div>
        ) : (
          <div className="p-4 space-y-4 text-xs overflow-y-auto">
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Package this project into a lightweight <span className="font-mono">.topopress.json</span> manifest (CRS, basemap URL, symbology rules, and embedded or external GeoJSON vector assets) ready to host on Dropbox and open directly in the standalone <span className="font-mono">/web-viewer</span> GitHub Pages app.
            </p>

            <div className="p-3 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
              <div>Project: {manifest.projectName}</div>
              <div>CRS: {manifest.crs} · Zoom: {manifest.zoom.toFixed(1)}</div>
              <div>Basemap: {manifest.basemap.name}</div>
              <div>Vector Layers Packaged: {manifest.layers.length} ({manifest.layers.reduce((a, l) => a + (l.inlineGeoJSON?.features.length ?? 0), 0)} total features)</div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={handleDownloadWebManifestOnly}
                className="p-3 rounded border border-slate-300 dark:border-slate-700 hover:border-emerald-500 text-left space-y-1"
              >
                <Download className="w-4 h-4 text-emerald-500" />
                <div className="font-semibold text-slate-900 dark:text-slate-100">Single JSON Manifest</div>
                <div className="text-[10.5px] text-slate-500">Drop directly into Dropbox & share link</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={handleDownloadWebZip}
                className="p-3 rounded border border-slate-300 dark:border-slate-700 hover:border-emerald-500 text-left space-y-1"
              >
                <Package className="w-4 h-4 text-sky-500" />
                <div className="font-semibold text-slate-900 dark:text-slate-100">Manifest + Assets ZIP</div>
                <div className="text-[10.5px] text-slate-500">Separate GeoJSON layers + manifest</div>
              </button>

              <button
                type="button"
                onClick={() => onPreviewInWebViewer(manifest)}
                className="p-3 rounded border border-emerald-500 bg-emerald-50 dark:bg-emerald-950/35 text-left space-y-1"
              >
                <Compass className="w-4 h-4 text-emerald-500" />
                <div className="font-semibold text-emerald-900 dark:text-emerald-200">Launch Web Viewer</div>
                <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300/80">
                  Test live in Dropbox viewer right now
                </div>
              </button>
            </div>

            {status && (
              <div className="p-2.5 rounded bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
                {status}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
