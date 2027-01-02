import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BBox,
  GeoFeature,
  GISLayer,
  LonLat,
  MapTool,
  ProfilePoint,
  ProfileSample,
  UnitsSystem,
} from '../gis/types';
import {
  getViewportBBox,
  lonLatToScreen,
  renderMapScene,
  screenToLonLat,
  zoomViewportAroundScreenPoint,
  type MapViewportState,
} from '../gis/mapRenderer';
import {
  areaAttributeForUnits,
  distanceAttributeForUnits,
  elevationAttributeForUnits,
  formatArea,
  formatDistance,
  polygonAreaSqM,
  polylineLengthM,
} from '../gis/geoprocessing';
import { sampleSyntheticElevationM } from '../gis/elevation';
import { sampleElevationGridAt } from '../gis/demCompare';

interface MapCanvas2DProps {
  layers: GISLayer[];
  activeLayerId: string | null;
  selectedFeatureIds: Set<string>;
  center: LonLat;
  zoom: number;
  crs: string;
  units: UnitsSystem;
  activeTool: MapTool;
  isDarkTheme: boolean;
  offlineMode: boolean;
  snapEnabled: boolean;
  snapTolerancePx: number;
  showGraticule: boolean;
  showScaleBar: boolean;
  showNorthArrow: boolean;
  profileLine: [LonLat, LonLat] | null;
  profilePoints?: ProfilePoint[];
  hoveredProfilePoint?: ProfileSample | null;
  contourBBoxPreview: BBox | null;
  canvasExportRef: React.MutableRefObject<HTMLCanvasElement | null>;
  onCenterZoomChange: (center: LonLat, zoom: number) => void;
  onCursorMove: (coord: LonLat, elevationM: number | null) => void;
  onSelectFeatures: (ids: string[], layerId?: string) => void;
  onAddFeature: (layerId: string, feature: GeoFeature) => void;
  onStartVertexEdit?: () => void;
  onUpdateFeatureVertex: (layerId: string, featureId: string, vertexIndex: number, newCoord: LonLat) => void;
  onInsertFeatureVertex?: (layerId: string, featureId: string, insertAfterIdx: number, newCoord: LonLat) => void;
  onDeleteFeatureVertex?: (layerId: string, featureId: string, vertexIndex: number) => void;
  onFinishVertexEdit?: (layerId: string, featureId: string) => void;
  onSplitLineAt: (layerId: string, featureId: string, clickCoord: LonLat) => void;
  onProfileLineComplete: (start: LonLat, end: LonLat) => void;
  onContourBBoxComplete: (bbox: BBox) => void;
  onOfflineTileFallbackNotice: (failedCount: number) => void;
}

export const MapCanvas2D: React.FC<MapCanvas2DProps> = ({
  layers,
  activeLayerId,
  selectedFeatureIds,
  center,
  zoom,
  crs,
  units,
  activeTool,
  isDarkTheme,
  offlineMode,
  snapEnabled,
  snapTolerancePx,
  showGraticule,
  showScaleBar,
  showNorthArrow,
  profileLine,
  profilePoints = [],
  hoveredProfilePoint = null,
  contourBBoxPreview,
  canvasExportRef,
  onCenterZoomChange,
  onCursorMove,
  onSelectFeatures,
  onAddFeature,
  onStartVertexEdit,
  onUpdateFeatureVertex,
  onInsertFeatureVertex,
  onDeleteFeatureVertex,
  onFinishVertexEdit,
  onSplitLineAt,
  onProfileLineComplete,
  onContourBBoxComplete,
  onOfflineTileFallbackNotice,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  const [tileTick, setTileTick] = useState(0);
  const handleTileLoaded = useCallback(() => setTileTick((t) => t + 1), []);

  // Interactive sketching / panning / dragging state
  const [sketchPts, setSketchPts] = useState<LonLat[]>([]);
  const [cursorLonLat, setCursorLonLat] = useState<LonLat | null>(null);
  const [snapTarget, setSnapTarget] = useState<LonLat | null>(null);
  const [dragBox, setDragBox] = useState<[LonLat, LonLat] | null>(null);
  const [rectDraft, setRectDraft] = useState<{
    start: LonLat;
    rawEnd: LonLat;
    isSquare: boolean;
    dragged: boolean;
    clickMode: boolean;
  } | null>(null);
  const [isMiddlePanning, setIsMiddlePanning] = useState(false);
  const [hoveredEdgeInsert, setHoveredEdgeInsert] = useState<{
    layerId: string;
    featureId: string;
    insertAfterIdx: number;
    coord: LonLat;
    screenPt: [number, number];
  } | null>(null);
  const [hoveredDeleteVertex, setHoveredDeleteVertex] = useState<{
    layerId: string;
    featureId: string;
    vertexIdx: number;
    screenPt: [number, number];
  } | null>(null);

  const panStartRef = useRef<{ x: number; y: number; startCenter: LonLat } | null>(null);
  const vertexDragRef = useRef<{ layerId: string; featureId: string; vertexIdx: number } | null>(null);

  // Reset sketch when tool switches
  useEffect(() => {
    setSketchPts([]);
    setDragBox(null);
    setRectDraft(null);
    setHoveredEdgeInsert(null);
    setHoveredDeleteVertex(null);
  }, [activeTool]);

  // Live Shift constraint toggle and Escape cancel while sketching rectangles or polygons
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        setRectDraft((prev) => (prev && !prev.isSquare ? { ...prev, isSquare: true } : prev));
      } else if (e.key === 'Escape') {
        setRectDraft(null);
        setSketchPts([]);
        setDragBox(null);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        setRectDraft((prev) => (prev && prev.isSquare ? { ...prev, isSquare: false } : prev));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(100, Math.floor(entry.contentRect.width));
        const h = Math.max(100, Math.floor(entry.contentRect.height));
        setSize({ width: w, height: h });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const vp: MapViewportState = { center, zoom, width: size.width, height: size.height };

  // Constrain opposite rectangle corner to a true 1:1 square in Web Mercator space when Shift is held
  const resolveRectOppositeCorner = (
    start: LonLat,
    rawEnd: LonLat,
    isSquare: boolean
  ): LonLat => {
    if (!isSquare) return rawEnd;
    const [x0, y0] = lonLatToScreen(start, vp);
    const [x1, y1] = lonLatToScreen(rawEnd, vp);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    if (side < 1e-6) return rawEnd;
    const sx2 = x0 + (dx >= 0 ? side : -side);
    const sy2 = y0 + (dy >= 0 ? side : -side);
    return screenToLonLat(sx2, sy2, vp);
  };

  // Find nearest vertex across visible vector layers for snapping (only when an editing/drawing tool needs snapping)
  const findSnapCoordinate = useCallback(
    (rawScreenX: number, rawScreenY: number, rawLonLat: LonLat): { coord: LonLat; snapped: LonLat | null } => {
      const toolNeedsSnap =
        activeTool.startsWith('draw') ||
        activeTool.startsWith('measure') ||
        activeTool === 'edit-vertex' ||
        activeTool === 'elevation-profile';
      if (!snapEnabled || !toolNeedsSnap) return { coord: rawLonLat, snapped: null };

      let bestDist = snapTolerancePx;
      let bestPt: LonLat | null = null;
      const vpBBox = getViewportBBox(vp);

      for (const l of layers) {
        if (!l.visible || l.kind !== 'vector' || !l.features || l.features.length === 0) continue;
        // Skip dense contour layers during vertex snapping so hovering stays 60 FPS
        if (l.features.length > 120 && l.features[0]?.properties?.contour_type !== undefined) {
          continue;
        }
        if (l.bounds) {
          const b = l.bounds;
          if (
            b.maxLon < vpBBox.minLon ||
            b.minLon > vpBBox.maxLon ||
            b.maxLat < vpBBox.minLat ||
            b.minLat > vpBBox.maxLat
          ) {
            continue;
          }
        }
        for (const f of l.features) {
          const verts: LonLat[] =
            f.geometry.type === 'Point'
              ? [f.geometry.coordinates as LonLat]
              : f.geometry.type === 'LineString'
                ? (f.geometry.coordinates as LonLat[])
                : (f.geometry.coordinates as LonLat[][])[0] ?? [];
          for (const v of verts) {
            const [vx, vy] = lonLatToScreen(v, vp);
            const d = Math.hypot(vx - rawScreenX, vy - rawScreenY);
            if (d < bestDist) {
              bestDist = d;
              bestPt = v;
            }
          }
        }
      }

      if (bestPt) return { coord: bestPt, snapped: bestPt };
      return { coord: rawLonLat, snapped: null };
    },
    [activeTool, layers, snapEnabled, snapTolerancePx, vp]
  );

  // Hit test vector feature near screen click
  const hitTestFeature = useCallback(
    (sx: number, sy: number): { layer: GISLayer; feature: GeoFeature } | null => {
      for (const l of layers) {
        if (!l.visible || l.kind !== 'vector' || !l.features) continue;
        for (const f of l.features) {
          if (f.geometry.type === 'Point') {
            const [px, py] = lonLatToScreen(f.geometry.coordinates as LonLat, vp);
            if (Math.hypot(px - sx, py - sy) <= 12) return { layer: l, feature: f };
          } else if (f.geometry.type === 'LineString') {
            const pts = f.geometry.coordinates as LonLat[];
            for (let i = 0; i < pts.length - 1; i++) {
              const [x1, y1] = lonLatToScreen(pts[i], vp);
              const [x2, y2] = lonLatToScreen(pts[i + 1], vp);
              const dx = x2 - x1;
              const dy = y2 - y1;
              const lenSq = dx * dx + dy * dy || 1;
              const t = Math.max(0, Math.min(1, ((sx - x1) * dx + (sy - y1) * dy) / lenSq));
              const d = Math.hypot(sx - (x1 + t * dx), sy - (y1 + t * dy));
              if (d <= 9) return { layer: l, feature: f };
            }
          } else if (f.geometry.type === 'Polygon') {
            const rings = f.geometry.coordinates as LonLat[][];
            const pointInRing = (ring: LonLat[]): boolean => {
              const screenRing = ring.map((p) => lonLatToScreen(p, vp));
              let inside = false;
              for (let i = 0, j = screenRing.length - 1; i < screenRing.length; j = i++) {
                const [xi, yi] = screenRing[i];
                const [xj, yj] = screenRing[j];
                const intersect =
                  yi > sy !== yj > sy && sx < ((xj - xi) * (sy - yi)) / (yj - yi + 1e-9) + xi;
                if (intersect) inside = !inside;
              }
              return inside;
            };
            if (rings.length > 0 && pointInRing(rings[0])) {
              let inHole = false;
              for (let h = 1; h < rings.length; h++) {
                if (pointInRing(rings[h])) {
                  inHole = true;
                  break;
                }
              }
              if (!inHole) return { layer: l, feature: f };
            }
          }
        }
      }
      return null;
    },
    [layers, vp]
  );

  // Main Canvas render pass
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvasExportRef.current = canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(size.width * dpr);
    const targetH = Math.floor(size.height * dpr);
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    ctx.save();
    ctx.scale(dpr, dpr);

    const vertexToolMode =
      activeTool === 'edit-vertex'
        ? 'move'
        : activeTool === 'add-vertex'
          ? 'add'
          : activeTool === 'delete-vertex'
            ? 'delete'
            : null;

    const { tilesFailed } = renderMapScene(ctx, {
      layers,
      vp,
      crs,
      units,
      isDarkTheme,
      offlineMode,
      showGraticule,
      showScaleBar,
      showNorthArrow,
      selectedFeatureIds,
      activeLayerId,
      editVertexMode: activeTool === 'edit-vertex',
      vertexToolMode,
      onTileLoaded: handleTileLoaded,
    });
    onOfflineTileFallbackNotice(tilesFailed);

    // Draw existing elevation profile line, endpoints A/B, placed named points, and live hover beacon
    if (profileLine) {
      const [s0, s1] = [lonLatToScreen(profileLine[0], vp), lonLatToScreen(profileLine[1], vp)];
      ctx.save();
      // Subtle dark casing behind dashed line for visibility on both bright & dark basemaps
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.7)';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(s0[0], s0[1]);
      ctx.lineTo(s1[0], s1[1]);
      ctx.stroke();

      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      ctx.moveTo(s0[0], s0[1]);
      ctx.lineTo(s1[0], s1[1]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Endpoints A (Start) and B (End)
      [s0, s1].forEach(([px, py], i) => {
        ctx.fillStyle = i === 0 ? '#10b981' : '#f97316';
        ctx.beginPath();
        ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#0f172a';
        ctx.font = '700 9.5px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(i === 0 ? 'A' : 'B', px, py + 0.5);
      });

      // Placed named points along the profile line
      const sortedPts = [...profilePoints].sort((a, b) => a.distanceM - b.distanceM);
      sortedPts.forEach((pt, idx) => {
        const [px, py] = lonLatToScreen([pt.lon, pt.lat], vp);
        ctx.fillStyle = '#0ea5e9';
        ctx.beginPath();
        ctx.arc(px, py, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        const label = `P${idx + 1}: ${pt.name}`;
        ctx.font = '600 11px sans-serif';
        const tw = ctx.measureText(label).width + 10;
        const bx = px + 9;
        const by = py - 20;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(bx, by, tw, 18);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx, by, tw, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + 5, by + 9.5);
      });

      // Synchronized live hover crosshair beacon from TerrainProfileModal
      if (hoveredProfilePoint) {
        const [hx, hy] = lonLatToScreen([hoveredProfilePoint.lon, hoveredProfilePoint.lat], vp);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(hx, hy, 10, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(hx, hy, 10, 0, Math.PI * 2);
        ctx.stroke();

        // Crosshair ticks
        ctx.beginPath();
        ctx.moveTo(hx - 15, hy);
        ctx.lineTo(hx - 5, hy);
        ctx.moveTo(hx + 5, hy);
        ctx.lineTo(hx + 15, hy);
        ctx.moveTo(hx, hy - 15);
        ctx.lineTo(hx, hy - 5);
        ctx.moveTo(hx, hy + 5);
        ctx.lineTo(hx, hy + 15);
        ctx.stroke();

        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(hx, hy, 3.5, 0, Math.PI * 2);
        ctx.fill();

        const elevTxt =
          units === 'imperial'
            ? `${(hoveredProfilePoint.elevationM * 3.28084).toFixed(0)} ft`
            : `${hoveredProfilePoint.elevationM.toFixed(1)} m`;
        const distTxt = formatDistance(hoveredProfilePoint.distanceM, units);
        const readout = `${distTxt} · ${elevTxt}`;
        ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
        const rw = ctx.measureText(readout).width + 12;
        const rx = hx + 14;
        const ry = hy + 10;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
        ctx.fillRect(rx, ry, rw, 20);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(rx, ry, rw, 20);
        ctx.fillStyle = '#e0f2fe';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(readout, rx + 6, ry + 10.5);
      }

      ctx.restore();
    }

    // Draw contour bounding box preview (either dragging or persisted from modal)
    const activeBBox = dragBox
      ? {
          minLon: Math.min(dragBox[0][0], dragBox[1][0]),
          maxLon: Math.max(dragBox[0][0], dragBox[1][0]),
          minLat: Math.min(dragBox[0][1], dragBox[1][1]),
          maxLat: Math.max(dragBox[0][1], dragBox[1][1]),
        }
      : contourBBoxPreview;

    if (activeBBox) {
      const [x0, y0] = lonLatToScreen([activeBBox.minLon, activeBBox.maxLat], vp);
      const [x1, y1] = lonLatToScreen([activeBBox.maxLon, activeBBox.minLat], vp);
      ctx.save();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.restore();
    }

    // Draw live rectangle / square digitizing preview
    if (rectDraft) {
      const end = resolveRectOppositeCorner(rectDraft.start, rectDraft.rawEnd, rectDraft.isSquare);
      const minLon = Math.min(rectDraft.start[0], end[0]);
      const maxLon = Math.max(rectDraft.start[0], end[0]);
      const minLat = Math.min(rectDraft.start[1], end[1]);
      const maxLat = Math.max(rectDraft.start[1], end[1]);
      const nw: LonLat = [minLon, maxLat];
      const ne: LonLat = [maxLon, maxLat];
      const se: LonLat = [maxLon, minLat];
      const sw: LonLat = [minLon, minLat];

      const [rx0, ry0] = lonLatToScreen(nw, vp);
      const [rx1, ry1] = lonLatToScreen(se, vp);
      const rw = rx1 - rx0;
      const rh = ry1 - ry0;

      ctx.save();
      ctx.fillStyle = rectDraft.isSquare
        ? 'rgba(14, 165, 233, 0.2)'
        : 'rgba(16, 185, 129, 0.2)';
      ctx.strokeStyle = rectDraft.isSquare ? '#0ea5e9' : '#10b981';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(rx0, ry0, rw, rh);
      ctx.strokeRect(rx0, ry0, rw, rh);

      // Corner handles
      ctx.setLineDash([]);
      const cornerCoords: Array<[number, number]> = [
        [rx0, ry0],
        [rx1, ry0],
        [rx1, ry1],
        [rx0, ry1],
      ];
      for (const [cx, cy] of cornerCoords) {
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = rectDraft.isSquare ? '#0284c7' : '#0f766e';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(cx, cy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Live W × H + Area readout next to dragged corner
      if (Math.abs(rw) >= 3 && Math.abs(rh) >= 3) {
        const [ex, ey] = lonLatToScreen(end, vp);
        const wM = polylineLengthM([nw, ne]);
        const hM = polylineLengthM([nw, sw]);
        const areaSqM = polygonAreaSqM([nw, ne, se, sw, nw]);
        const label = `${rectDraft.isSquare ? 'Square' : 'Rect'}: ${formatDistance(wM, units)} × ${formatDistance(hM, units)} · ${formatArea(areaSqM, units)}`;
        ctx.font = '600 11px "IBM Plex Mono", monospace';
        const tw = ctx.measureText(label).width + 14;
        const bx = Math.min(vp.width - tw - 8, Math.max(8, ex + 12));
        const by = Math.max(28, ey - 24);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.fillRect(bx, by, tw, 22);
        ctx.strokeStyle = rectDraft.isSquare ? '#38bdf8' : '#10b981';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx, by, tw, 22);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(label, bx + 7, by + 15);
      }
      ctx.restore();
    }

    // Draw live sketching / measuring rubber-band geometry
    if (sketchPts.length > 0) {
      const pts = cursorLonLat ? [...sketchPts, cursorLonLat] : sketchPts;
      ctx.save();
      ctx.strokeStyle = activeTool.startsWith('measure') ? '#38bdf8' : '#10b981';
      ctx.fillStyle = activeTool.startsWith('measure')
        ? 'rgba(56, 189, 248, 0.18)'
        : 'rgba(16, 185, 129, 0.2)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      pts.forEach((pt, idx) => {
        const [sx, sy] = lonLatToScreen(pt, vp);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      if ((activeTool === 'draw-polygon' || activeTool === 'measure-area') && pts.length >= 3) {
        ctx.closePath();
        ctx.fill();
      }
      ctx.stroke();

      // Vertex nodes
      ctx.setLineDash([]);
      sketchPts.forEach((pt) => {
        const [sx, sy] = lonLatToScreen(pt, vp);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#0f766e';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(sx, sy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });

      // Live measurement readout pill next to cursor
      if (pts.length >= 2 && (activeTool === 'measure-distance' || activeTool === 'measure-area')) {
        const last = lonLatToScreen(pts[pts.length - 1], vp);
        const text =
          activeTool === 'measure-distance'
            ? `Dist: ${formatDistance(polylineLengthM(pts), units)}`
            : `Area: ${formatArea(polygonAreaSqM(pts), units)}`;
        ctx.font = '600 11px "IBM Plex Mono", monospace';
        const tw = ctx.measureText(text).width + 14;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(last[0] + 12, last[1] - 24, tw, 22);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.strokeRect(last[0] + 12, last[1] - 24, tw, 22);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(text, last[0] + 19, last[1] - 9);
      }

      ctx.restore();
    }

    // Draw live Add Vertex hover preview on segment
    if (activeTool === 'add-vertex' && hoveredEdgeInsert) {
      const [hx, hy] = hoveredEdgeInsert.screenPt;
      ctx.save();
      ctx.fillStyle = '#10b981';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(hx, hy, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(hx - 3.5, hy);
      ctx.lineTo(hx + 3.5, hy);
      ctx.moveTo(hx, hy - 3.5);
      ctx.lineTo(hx, hy + 3.5);
      ctx.stroke();
      ctx.restore();
    }

    // Draw live Delete Vertex hover highlight
    if (activeTool === 'delete-vertex' && hoveredDeleteVertex) {
      const [hx, hy] = hoveredDeleteVertex.screenPt;
      ctx.save();
      ctx.fillStyle = '#e11d48';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(hx, hy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(hx - 3.2, hy - 3.2);
      ctx.lineTo(hx + 3.2, hy + 3.2);
      ctx.moveTo(hx + 3.2, hy - 3.2);
      ctx.lineTo(hx - 3.2, hy + 3.2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw snap indicator crosshair
    if (snapTarget && (activeTool.startsWith('draw') || activeTool === 'edit-vertex' || activeTool.startsWith('measure'))) {
      const [sx, sy] = lonLatToScreen(snapTarget, vp);
      ctx.save();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.8;
      ctx.strokeRect(sx - 6, sy - 6, 12, 12);
      ctx.restore();
    }

    ctx.restore();
  }, [
    layers,
    vp.center[0],
    vp.center[1],
    vp.zoom,
    size.width,
    size.height,
    crs,
    units,
    isDarkTheme,
    offlineMode,
    showGraticule,
    showScaleBar,
    showNorthArrow,
    selectedFeatureIds,
    activeLayerId,
    activeTool,
    tileTick,
    sketchPts,
    cursorLonLat,
    snapTarget,
    dragBox,
    rectDraft,
    profileLine,
    profilePoints,
    hoveredProfilePoint,
    contourBBoxPreview,
    hoveredEdgeInsert,
    hoveredDeleteVertex,
  ]);

  const finalizeRectangle = (start: LonLat, end: LonLat, isSquare: boolean) => {
    const [x0, y0] = lonLatToScreen(start, vp);
    const [x1, y1] = lonLatToScreen(end, vp);
    if (Math.abs(x1 - x0) < 3 || Math.abs(y1 - y0) < 3) return;

    const minLon = Math.min(start[0], end[0]);
    const maxLon = Math.max(start[0], end[0]);
    const minLat = Math.min(start[1], end[1]);
    const maxLat = Math.max(start[1], end[1]);

    const nw: LonLat = [minLon, maxLat];
    const ne: LonLat = [maxLon, maxLat];
    const se: LonLat = [maxLon, minLat];
    const sw: LonLat = [minLon, minLat];
    const closed: LonLat[] = [nw, ne, se, sw, nw];

    const targetLayer =
      layers.find((l) => l.id === activeLayerId && l.kind === 'vector' && l.geometryType === 'Polygon') ??
      layers.find((l) => l.kind === 'vector' && l.geometryType === 'Polygon');
    const count = (targetLayer?.features?.length ?? 0) + 1;

    const widthM = polylineLengthM([nw, ne]);
    const heightM = polylineLengthM([nw, sw]);
    const widthAttr = distanceAttributeForUnits(widthM, units, 'width');
    const heightAttr = distanceAttributeForUnits(heightM, units, 'height');
    const areaAttr = areaAttributeForUnits(polygonAreaSqM(closed), units);
    const perimAttr = distanceAttributeForUnits(polylineLengthM(closed), units, 'perimeter');

    onAddFeature(targetLayer?.id ?? '', {
      id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      geometry: { type: 'Polygon', coordinates: [closed] },
      properties: {
        id: `${isSquare ? 'SQ' : 'RC'}-${String(count).padStart(2, '0')}`,
        name: `${isSquare ? 'Square' : 'Rectangle'} ${count}`,
        shape: isSquare ? 'Square' : 'Rectangle',
        [widthAttr.key]: widthAttr.value,
        [heightAttr.key]: heightAttr.value,
        [areaAttr.key]: areaAttr.value,
        [perimAttr.key]: perimAttr.value,
      },
    });
  };

  const getLocalCoords = (e: React.MouseEvent): { sx: number; sy: number; lonLat: LonLat } => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    return { sx, sy, lonLat: screenToLonLat(sx, sy, vp) };
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    // Middle mouse button always pans regardless of active tool
    if (e.button === 1) {
      e.preventDefault();
      panStartRef.current = { x: e.clientX, y: e.clientY, startCenter: center };
      setIsMiddlePanning(true);
      return;
    }
    if (e.button !== 0) return;
    const { sx, sy, lonLat } = getLocalCoords(e);
    const { coord } = findSnapCoordinate(sx, sy, lonLat);

    if (activeTool === 'pan') {
      panStartRef.current = { x: e.clientX, y: e.clientY, startCenter: center };
      return;
    }

    if (activeTool === 'contour-bbox') {
      setDragBox([coord, coord]);
      return;
    }

    if (activeTool === 'draw-rectangle') {
      if (rectDraft && rectDraft.clickMode) {
        const end = resolveRectOppositeCorner(rectDraft.start, coord, e.shiftKey);
        setRectDraft(null);
        finalizeRectangle(rectDraft.start, end, e.shiftKey);
      } else {
        setRectDraft({
          start: coord,
          rawEnd: coord,
          isSquare: e.shiftKey,
          dragged: false,
          clickMode: false,
        });
      }
      return;
    }

    // Helper: editable targets for Move / Add / Delete Vertex tools
    // Prioritizes currently selected vector features across any visible layer; falls back to active vector layer.
    const getVertexTargets = (): Array<{ layer: GISLayer; feature: GeoFeature }> => {
      const targets: Array<{ layer: GISLayer; feature: GeoFeature }> = [];
      if (selectedFeatureIds.size > 0) {
        for (const l of layers) {
          if (!l.visible || l.kind !== 'vector' || !l.features) continue;
          for (const f of l.features) {
            if (selectedFeatureIds.has(f.id)) targets.push({ layer: l, feature: f });
          }
        }
        return targets;
      }
      if (activeLayerId) {
        const layer = layers.find((l) => l.id === activeLayerId && l.visible && l.kind === 'vector');
        const isHugeContourLayer =
          (layer?.features?.length ?? 0) > 500 &&
          layer?.features?.[0]?.properties?.contour_type !== undefined;
        if (layer?.features && !isHugeContourLayer) {
          for (const f of layer.features) targets.push({ layer, feature: f });
        }
      }
      return targets;
    };

    if (activeTool === 'edit-vertex') {
      const targets = getVertexTargets();
      for (const { layer, feature: f } of targets) {
        const rawVerts: LonLat[] =
          f.geometry.type === 'Point'
            ? [f.geometry.coordinates as LonLat]
            : f.geometry.type === 'LineString'
              ? (f.geometry.coordinates as LonLat[])
              : (f.geometry.coordinates as LonLat[][])[0] ?? [];
        const uniqueLen =
          f.geometry.type === 'Polygon' &&
          rawVerts.length > 1 &&
          rawVerts[0][0] === rawVerts[rawVerts.length - 1][0] &&
          rawVerts[0][1] === rawVerts[rawVerts.length - 1][1]
            ? rawVerts.length - 1
            : rawVerts.length;
        for (let idx = 0; idx < uniqueLen; idx++) {
          const [vx, vy] = lonLatToScreen(rawVerts[idx], vp);
          if (Math.hypot(vx - sx, vy - sy) <= 11) {
            onStartVertexEdit?.();
            vertexDragRef.current = { layerId: layer.id, featureId: f.id, vertexIdx: idx };
            return;
          }
        }
      }
      // Allow clicking another feature to select it for vertex editing
      const hit = hitTestFeature(sx, sy);
      if (hit) {
        onSelectFeatures([hit.feature.id], hit.layer.id);
      }
      return;
    }

    if (activeTool === 'add-vertex') {
      const targets = getVertexTargets();
      let bestHit: {
        layerId: string;
        featureId: string;
        insertAfterIdx: number;
        coord: LonLat;
        dist: number;
      } | null = null;

      for (const { layer, feature: f } of targets) {
        if (f.geometry.type === 'Point') continue;
        const rawVerts =
          f.geometry.type === 'LineString'
            ? (f.geometry.coordinates as LonLat[])
            : (f.geometry.coordinates as LonLat[][])[0] ?? [];
        if (rawVerts.length < 2) continue;
        const isClosedPoly =
          f.geometry.type === 'Polygon' &&
          rawVerts[0][0] === rawVerts[rawVerts.length - 1][0] &&
          rawVerts[0][1] === rawVerts[rawVerts.length - 1][1];
        const segCount =
          f.geometry.type === 'Polygon'
            ? isClosedPoly
              ? rawVerts.length - 1
              : rawVerts.length
            : rawVerts.length - 1;

        for (let i = 0; i < segCount; i++) {
          const a = rawVerts[i];
          const b = rawVerts[(i + 1) % rawVerts.length];
          const [ax, ay] = lonLatToScreen(a, vp);
          const [bx, by] = lonLatToScreen(b, vp);
          const dx = bx - ax;
          const dy = by - ay;
          const lenSq = dx * dx + dy * dy;
          if (lenSq < 1) continue;
          const rawT = ((sx - ax) * dx + (sy - ay) * dy) / lenSq;
          const clampedT = Math.max(0.04, Math.min(0.96, rawT));
          const px = ax + clampedT * dx;
          const py = ay + clampedT * dy;
          const d = Math.hypot(sx - px, sy - py);
          if (d <= 18 && (!bestHit || d < bestHit.dist)) {
            // Snap gently to exact midpoint if clicking near the midpoint '+' marker
            const midX = (ax + bx) * 0.5;
            const midY = (ay + by) * 0.5;
            const useMid = Math.hypot(sx - midX, sy - midY) <= 9;
            const insertCoord: LonLat = useMid
              ? [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
              : screenToLonLat(px, py, vp);
            bestHit = {
              layerId: layer.id,
              featureId: f.id,
              insertAfterIdx: i,
              coord: insertCoord,
              dist: d,
            };
          }
        }
      }

      if (bestHit) {
        onInsertFeatureVertex?.(bestHit.layerId, bestHit.featureId, bestHit.insertAfterIdx, bestHit.coord);
        setHoveredEdgeInsert(null);
        return;
      }

      // Clicking a different feature selects it so user can immediately add vertices to it
      const hit = hitTestFeature(sx, sy);
      if (hit) {
        onSelectFeatures([hit.feature.id], hit.layer.id);
      }
      return;
    }

    if (activeTool === 'delete-vertex') {
      const targets = getVertexTargets();
      let bestVert: { layerId: string; featureId: string; vertexIdx: number; dist: number } | null = null;
      for (const { layer, feature: f } of targets) {
        if (f.geometry.type === 'Point') continue;
        const rawVerts =
          f.geometry.type === 'LineString'
            ? (f.geometry.coordinates as LonLat[])
            : (f.geometry.coordinates as LonLat[][])[0] ?? [];
        const uniqueLen =
          f.geometry.type === 'Polygon' &&
          rawVerts.length > 1 &&
          rawVerts[0][0] === rawVerts[rawVerts.length - 1][0] &&
          rawVerts[0][1] === rawVerts[rawVerts.length - 1][1]
            ? rawVerts.length - 1
            : rawVerts.length;
        for (let idx = 0; idx < uniqueLen; idx++) {
          const [vx, vy] = lonLatToScreen(rawVerts[idx], vp);
          const d = Math.hypot(vx - sx, vy - sy);
          if (d <= 12 && (!bestVert || d < bestVert.dist)) {
            bestVert = { layerId: layer.id, featureId: f.id, vertexIdx: idx, dist: d };
          }
        }
      }
      if (bestVert) {
        onDeleteFeatureVertex?.(bestVert.layerId, bestVert.featureId, bestVert.vertexIdx);
        setHoveredDeleteVertex(null);
        return;
      }
      const hit = hitTestFeature(sx, sy);
      if (hit) {
        onSelectFeatures([hit.feature.id], hit.layer.id);
      }
      return;
    }

    if (activeTool === 'select' || activeTool === 'identify') {
      const hit = hitTestFeature(sx, sy);
      if (hit) {
        onSelectFeatures([hit.feature.id], hit.layer.id);
      } else {
        onSelectFeatures([]);
      }
      return;
    }

    if (activeTool === 'split-line') {
      const hit = hitTestFeature(sx, sy);
      if (hit && hit.feature.geometry.type === 'LineString') {
        onSplitLineAt(hit.layer.id, hit.feature.id, coord);
      }
      return;
    }

    if (activeTool === 'draw-point') {
      const targetLayer =
        layers.find((l) => l.id === activeLayerId && l.kind === 'vector' && l.geometryType === 'Point') ??
        layers.find((l) => l.kind === 'vector' && l.geometryType === 'Point');
      const count = (targetLayer?.features?.length ?? 0) + 1;
      const elevKey = units === 'imperial' ? 'elevation_ft' : 'elevation_m';

      let initialElevVal: number | string = 'Querying 1m DEM...';
      let initialElevSource = 'USGS 3DEP 1m DEM';

      if (offlineMode) {
        let sampledElev = Number.NaN;
        for (const l of layers) {
          if (l.visible && l.elevationGrid) {
            const v = sampleElevationGridAt(l.elevationGrid, coord[0], coord[1], 'bilinear');
            if (Number.isFinite(v)) {
              sampledElev = v;
              break;
            }
          }
        }
        const elevM = Number.isFinite(sampledElev)
          ? sampledElev
          : sampleSyntheticElevationM(coord[0], coord[1]);
        const elevAttr = elevationAttributeForUnits(elevM, units);
        initialElevVal = elevAttr.value;
        initialElevSource = Number.isFinite(sampledElev) ? 'Loaded DEM Layer' : 'Offline Fallback';
      }

      onAddFeature(targetLayer?.id ?? '', {
        id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        geometry: { type: 'Point', coordinates: coord },
        properties: {
          id: `PT-${String(count).padStart(2, '0')}`,
          name: `Point ${count}`,
          [elevKey]: initialElevVal,
          elevation_source: initialElevSource,
        },
      });
      return;
    }

    if (activeTool === 'elevation-profile') {
      if (sketchPts.length === 0) {
        setSketchPts([coord]);
      } else {
        onProfileLineComplete(sketchPts[0], coord);
        setSketchPts([]);
      }
      return;
    }

    if (
      activeTool === 'draw-line' ||
      activeTool === 'draw-polygon' ||
      activeTool === 'measure-distance' ||
      activeTool === 'measure-area'
    ) {
      setSketchPts((prev) => [...prev, coord]);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const { sx, sy, lonLat } = getLocalCoords(e);
    const { coord, snapped } = findSnapCoordinate(sx, sy, lonLat);
    // Only update cursorLonLat state when an active rubber-band sketch needs redrawing
    if (sketchPts.length > 0) {
      setCursorLonLat(coord);
    }
    setSnapTarget((prev) => {
      if (prev === snapped) return prev;
      if (prev && snapped && prev[0] === snapped[0] && prev[1] === snapped[1]) return prev;
      return snapped;
    });
    let cursorElev = Number.NaN;
    for (const l of layers) {
      if (l.visible && l.elevationGrid) {
        const v = sampleElevationGridAt(l.elevationGrid, coord[0], coord[1], 'bilinear');
        if (Number.isFinite(v)) {
          cursorElev = v;
          break;
        }
      }
    }
    onCursorMove(coord, Number.isFinite(cursorElev) ? cursorElev : null);

    if (panStartRef.current) {
      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      const startVp: MapViewportState = { ...vp, center: panStartRef.current.startCenter };
      const newCenter = screenToLonLat(vp.width / 2 - dx, vp.height / 2 - dy, startVp);
      onCenterZoomChange(newCenter, zoom);
      return;
    }

    if (dragBox) {
      setDragBox([dragBox[0], coord]);
      return;
    }

    if (rectDraft) {
      const [x0, y0] = lonLatToScreen(rectDraft.start, vp);
      const dragged = rectDraft.dragged || Math.hypot(sx - x0, sy - y0) > 4;
      setRectDraft({
        ...rectDraft,
        rawEnd: coord,
        isSquare: e.shiftKey,
        dragged,
      });
      return;
    }

    if (vertexDragRef.current) {
      const { layerId, featureId, vertexIdx } = vertexDragRef.current;
      onUpdateFeatureVertex(layerId, featureId, vertexIdx, coord);
      return;
    }

    // Live hover targets for Add Vertex & Delete Vertex tools
    if (activeTool === 'add-vertex' || activeTool === 'delete-vertex') {
      const targets: Array<{ layer: GISLayer; feature: GeoFeature }> = [];
      if (selectedFeatureIds.size > 0) {
        for (const l of layers) {
          if (!l.visible || l.kind !== 'vector' || !l.features) continue;
          for (const f of l.features) {
            if (selectedFeatureIds.has(f.id)) targets.push({ layer: l, feature: f });
          }
        }
      } else if (activeLayerId) {
        const layer = layers.find((l) => l.id === activeLayerId && l.visible && l.kind === 'vector');
        const isHugeContourLayer =
          (layer?.features?.length ?? 0) > 500 &&
          layer?.features?.[0]?.properties?.contour_type !== undefined;
        if (layer?.features && !isHugeContourLayer) {
          for (const f of layer.features) targets.push({ layer, feature: f });
        }
      }

      if (activeTool === 'add-vertex') {
        let best: {
          layerId: string;
          featureId: string;
          insertAfterIdx: number;
          coord: LonLat;
          screenPt: [number, number];
          dist: number;
        } | null = null;
        for (const { layer, feature: f } of targets) {
          if (f.geometry.type === 'Point') continue;
          const rawVerts =
            f.geometry.type === 'LineString'
              ? (f.geometry.coordinates as LonLat[])
              : (f.geometry.coordinates as LonLat[][])[0] ?? [];
          if (rawVerts.length < 2) continue;
          const isClosedPoly =
            f.geometry.type === 'Polygon' &&
            rawVerts[0][0] === rawVerts[rawVerts.length - 1][0] &&
            rawVerts[0][1] === rawVerts[rawVerts.length - 1][1];
          const segCount =
            f.geometry.type === 'Polygon'
              ? isClosedPoly
                ? rawVerts.length - 1
                : rawVerts.length
              : rawVerts.length - 1;
          for (let i = 0; i < segCount; i++) {
            const a = rawVerts[i];
            const b = rawVerts[(i + 1) % rawVerts.length];
            const [ax, ay] = lonLatToScreen(a, vp);
            const [bx, by] = lonLatToScreen(b, vp);
            const dx = bx - ax;
            const dy = by - ay;
            const lenSq = dx * dx + dy * dy;
            if (lenSq < 1) continue;
            const rawT = ((sx - ax) * dx + (sy - ay) * dy) / lenSq;
            const clampedT = Math.max(0.04, Math.min(0.96, rawT));
            const px = ax + clampedT * dx;
            const py = ay + clampedT * dy;
            const d = Math.hypot(sx - px, sy - py);
            if (d <= 18 && (!best || d < best.dist)) {
              const midX = (ax + bx) * 0.5;
              const midY = (ay + by) * 0.5;
              const useMid = Math.hypot(sx - midX, sy - midY) <= 9;
              const screenPt: [number, number] = useMid ? [midX, midY] : [px, py];
              const insertCoord: LonLat = useMid
                ? [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
                : screenToLonLat(px, py, vp);
              best = {
                layerId: layer.id,
                featureId: f.id,
                insertAfterIdx: i,
                coord: insertCoord,
                screenPt,
                dist: d,
              };
            }
          }
        }
        setHoveredEdgeInsert(
          best
            ? {
                layerId: best.layerId,
                featureId: best.featureId,
                insertAfterIdx: best.insertAfterIdx,
                coord: best.coord,
                screenPt: best.screenPt,
              }
            : null
        );
      } else {
        let bestVert: {
          layerId: string;
          featureId: string;
          vertexIdx: number;
          screenPt: [number, number];
          dist: number;
        } | null = null;
        for (const { layer, feature: f } of targets) {
          if (f.geometry.type === 'Point') continue;
          const rawVerts =
            f.geometry.type === 'LineString'
              ? (f.geometry.coordinates as LonLat[])
              : (f.geometry.coordinates as LonLat[][])[0] ?? [];
          const uniqueLen =
            f.geometry.type === 'Polygon' &&
            rawVerts.length > 1 &&
            rawVerts[0][0] === rawVerts[rawVerts.length - 1][0] &&
            rawVerts[0][1] === rawVerts[rawVerts.length - 1][1]
              ? rawVerts.length - 1
              : rawVerts.length;
          for (let idx = 0; idx < uniqueLen; idx++) {
            const [vx, vy] = lonLatToScreen(rawVerts[idx], vp);
            const d = Math.hypot(vx - sx, vy - sy);
            if (d <= 12 && (!bestVert || d < bestVert.dist)) {
              bestVert = {
                layerId: layer.id,
                featureId: f.id,
                vertexIdx: idx,
                screenPt: [vx, vy],
                dist: d,
              };
            }
          }
        }
        setHoveredDeleteVertex(
          bestVert
            ? {
                layerId: bestVert.layerId,
                featureId: bestVert.featureId,
                vertexIdx: bestVert.vertexIdx,
                screenPt: bestVert.screenPt,
              }
            : null
        );
      }
    }
  };

  const handleMouseUp = () => {
    panStartRef.current = null;
    setIsMiddlePanning(false);
    const finishedDrag = vertexDragRef.current;
    vertexDragRef.current = null;
    if (finishedDrag) {
      onFinishVertexEdit?.(finishedDrag.layerId, finishedDrag.featureId);
    }
    if (rectDraft && !rectDraft.clickMode) {
      if (rectDraft.dragged) {
        const end = resolveRectOppositeCorner(rectDraft.start, rectDraft.rawEnd, rectDraft.isSquare);
        setRectDraft(null);
        finalizeRectangle(rectDraft.start, end, rectDraft.isSquare);
      } else {
        setRectDraft((prev) => (prev ? { ...prev, clickMode: true } : null));
      }
    }
    if (dragBox) {
      const bbox: BBox = {
        minLon: Math.min(dragBox[0][0], dragBox[1][0]),
        maxLon: Math.max(dragBox[0][0], dragBox[1][0]),
        minLat: Math.min(dragBox[0][1], dragBox[1][1]),
        maxLat: Math.max(dragBox[0][1], dragBox[1][1]),
      };
      setDragBox(null);
      if (bbox.maxLon - bbox.minLon > 0.0005 && bbox.maxLat - bbox.minLat > 0.0005) {
        onContourBBoxComplete(bbox);
      }
    }
  };

  const handleDoubleClick = () => {
    if (activeTool === 'draw-line' && sketchPts.length >= 2) {
      const targetLayer =
        layers.find((l) => l.id === activeLayerId && l.kind === 'vector' && l.geometryType === 'LineString') ??
        layers.find((l) => l.kind === 'vector' && l.geometryType === 'LineString');
      const count = (targetLayer?.features?.length ?? 0) + 1;
      const lenAttr = distanceAttributeForUnits(polylineLengthM(sketchPts), units, 'length');
      onAddFeature(targetLayer?.id ?? '', {
        id: `ln-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        geometry: { type: 'LineString', coordinates: sketchPts },
        properties: {
          id: `LN-${String(count).padStart(2, '0')}`,
          name: `Line ${count}`,
          [lenAttr.key]: lenAttr.value,
        },
      });
      setSketchPts([]);
    } else if (activeTool === 'draw-polygon' && sketchPts.length >= 3) {
      const targetLayer =
        layers.find((l) => l.id === activeLayerId && l.kind === 'vector' && l.geometryType === 'Polygon') ??
        layers.find((l) => l.kind === 'vector' && l.geometryType === 'Polygon');
      const count = (targetLayer?.features?.length ?? 0) + 1;
      const closed = [...sketchPts, sketchPts[0]];
      const areaAttr = areaAttributeForUnits(polygonAreaSqM(closed), units);
      const perimAttr = distanceAttributeForUnits(polylineLengthM(closed), units, 'perimeter');
      onAddFeature(targetLayer?.id ?? '', {
        id: `pg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        geometry: { type: 'Polygon', coordinates: [closed] },
        properties: {
          id: `PG-${String(count).padStart(2, '0')}`,
          name: `Polygon ${count}`,
          [areaAttr.key]: areaAttr.value,
          [perimAttr.key]: perimAttr.value,
        },
      });
      setSketchPts([]);
    } else if (activeTool === 'measure-distance' || activeTool === 'measure-area') {
      setSketchPts([]);
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.35 : -0.35;
    const nextZoom = Math.max(2, Math.min(22, Number((zoom + delta).toFixed(2))));
    if (nextZoom === zoom) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) {
      onCenterZoomChange(center, nextZoom);
      return;
    }
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const nextCenter = zoomViewportAroundScreenPoint(sx, sy, nextZoom, vp);
    onCenterZoomChange(nextCenter, nextZoom);
  };

  const cursorClass = isMiddlePanning
    ? 'cursor-grabbing'
    : activeTool === 'pan'
      ? 'cursor-grab active:cursor-grabbing'
      : activeTool === 'select' || activeTool === 'identify'
        ? 'cursor-pointer'
        : 'cursor-crosshair';

  const toolBanner: Record<MapTool, string | null> = {
    pan: null,
    select: 'Select Mode — Click any vector feature to highlight & inspect attributes',
    identify: 'Identify Mode — Click a feature to open its attribute record',
    'draw-point': 'Digitize Point — Click map to place point (elevation sampled from USGS 1m DEM)',
    'draw-line': 'Digitize Line — Click vertices, double-click to finish LineString',
    'draw-polygon': 'Digitize Polygon — Click corners, double-click to close Polygon',
    'draw-rectangle': 'Digitize Rectangle — Click and drag (or click two corners); hold Shift for a perfect Square',
    'edit-vertex': 'Move Vertex — Drag red square handles on the selected feature (or click a feature to select)',
    'add-vertex': 'Add Vertex — Click any edge or green "+" midpoint on the selected Line/Polygon to insert a vertex',
    'delete-vertex': 'Delete Vertex — Click any red "×" vertex handle on the selected Line/Polygon to remove it',
    'split-line': 'Split Line — Click any LineString to split it into two segments',
    'measure-distance': 'Measure Distance — Click waypoints to measure, double-click to clear',
    'measure-area': 'Measure Area — Click polygon corners, double-click to clear',
    'elevation-profile': 'Terrain Profile — Click start point then end point to sample USGS 1m 3DEP elevation',
    'contour-bbox': '3DEP Contour Box — Drag a rectangle on the map to define contour extraction bounds',
  };

  const activeHint = toolBanner[activeTool];

  // Expose current viewport bounds via data attribute for quick debugging/accessibility
  const bbox = getViewportBBox(vp);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none"
      data-bbox={`${bbox.minLon.toFixed(4)},${bbox.minLat.toFixed(4)},${bbox.maxLon.toFixed(4)},${bbox.maxLat.toFixed(4)}`}
    >
      <canvas
        ref={canvasRef}
        style={{ width: size.width, height: size.height }}
        className={`block ${cursorClass}`}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onAuxClick={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
      />

      {activeHint && (
        <div className="pointer-events-none absolute top-2.5 left-1/2 -translate-x-1/2 z-10 px-3 py-1.5 rounded bg-slate-900/90 dark:bg-slate-950/92 text-slate-100 border border-slate-700 text-xs font-medium shadow-md whitespace-nowrap">
          {activeHint}
        </div>
      )}

      {/* Quick zoom controls */}
      <div className="absolute bottom-9 right-3 z-10 flex flex-col border border-slate-300 dark:border-slate-700 rounded overflow-hidden bg-white/95 dark:bg-slate-900/95 shadow-sm">
        <button
          type="button"
          onClick={() => onCenterZoomChange(center, Math.min(18, Number((zoom + 0.6).toFixed(2))))}
          title="Zoom In"
          className="w-7 h-7 flex items-center justify-center text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border-b border-slate-200 dark:border-slate-800"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => onCenterZoomChange(center, Math.max(4, Number((zoom - 0.6).toFixed(2))))}
          title="Zoom Out"
          className="w-7 h-7 flex items-center justify-center text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          −
        </button>
      </div>
    </div>
  );
};
