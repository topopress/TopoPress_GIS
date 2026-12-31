import React, { useEffect, useMemo, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Grid2x2,
  GripHorizontal,
  Layers,
  MapPin,
  Printer,
  Trash2,
  X,
} from 'lucide-react';
import type { ProfilePoint, ProfileSample, UnitsSystem } from '../gis/types';
import { formatCoordinate } from '../gis/crs';

type PaperSizeId = 'Letter' | 'Legal' | 'Tabloid' | 'A4' | 'A3' | 'A2' | 'A1';

const PAPER_SIZES_MM: Record<PaperSizeId, { w: number; h: number; label: string }> = {
  Letter: { w: 215.9, h: 279.4, label: 'Letter (8.5 × 11 in)' },
  Legal: { w: 215.9, h: 355.6, label: 'Legal (8.5 × 14 in)' },
  Tabloid: { w: 279.4, h: 431.8, label: 'Tabloid (11 × 17 in)' },
  A4: { w: 210, h: 297, label: 'A4 (210 × 297 mm)' },
  A3: { w: 297, h: 420, label: 'A3 (297 × 420 mm)' },
  A2: { w: 420, h: 594, label: 'A2 (420 × 594 mm)' },
  A1: { w: 594, h: 841, label: 'A1 (594 × 841 mm)' },
};

interface TerrainProfileModalProps {
  projectName: string;
  samples: ProfileSample[];
  points: ProfilePoint[];
  hoveredPoint: ProfileSample | null;
  units: UnitsSystem;
  crs: string;
  sourceLabel?: string;
  onHoverPointChange: (sample: ProfileSample | null) => void;
  onAddPoint: (point: ProfilePoint) => void;
  onRenamePoint: (id: string, name: string) => void;
  onDeletePoint: (id: string) => void;
  onClearPoints: () => void;
  onSavePointsAsLayer?: () => void;
  onStartNewProfile: () => void;
  onClearProfile: () => void;
  onClose: () => void;
}

const FT_PER_M = 3.28084;

function niceStepFromRough(rough: number): number {
  if (!Number.isFinite(rough) || rough <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  if (norm <= 1.5) return 1 * mag;
  if (norm <= 3) return 2 * mag;
  if (norm <= 7) return 5 * mag;
  return 10 * mag;
}

function niceTickStep(span: number, targetTicks: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  return niceStepFromRough(span / Math.max(2, targetTicks));
}

function buildTicks(minVal: number, maxVal: number, targetTicks: number): number[] {
  const step = niceTickStep(maxVal - minVal, targetTicks);
  const start = Math.ceil(minVal / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= maxVal + step * 1e-6 && ticks.length < 30; v += step) {
    ticks.push(Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(6)));
  }
  return ticks;
}

interface ProfileChartLayout {
  plotLeft: number;
  plotTop: number;
  plotW: number;
  plotH: number;
  chartMinM: number;
  chartMaxM: number;
  yTicksDisp: number[];
  xTicksDisp: number[];
  xDivisorM: number;
  xUnitLabel: string;
  yUnitLabel: string;
  verticalExaggeration: number;
  squareGridStepDisp: number | null;
  toX: (distM: number) => number;
  toY: (elevM: number) => number;
}

/**
 * Compute chart plot frame, axis ticks, and coordinate transforms for either:
 * - Auto Fit mode (fills plot area cleanly; reports actual Vertical Exaggeration)
 * - 1:1 Square Grid mode (identical px/ft or px/m on both axes and identical grid step
 *   on X and Y so every grid cell is a geometric square and slopes display at true angle)
 */
function computeProfileChartLayout(opts: {
  totalDistM: number;
  rawMinM: number;
  rawMaxM: number;
  units: UnitsSystem;
  availLeft: number;
  availTop: number;
  availW: number;
  availH: number;
  squareGrid1to1: boolean;
  targetYTicks: number;
  targetXTicks: number;
}): ProfileChartLayout {
  const {
    totalDistM,
    rawMinM,
    rawMaxM,
    units,
    availLeft,
    availTop,
    availW,
    availH,
    squareGrid1to1,
    targetYTicks,
    targetXTicks,
  } = opts;

  const safeDistM = Math.max(1, totalDistM);
  const linearScale = units === 'imperial' ? FT_PER_M : 1;
  const yUnitLabel = units === 'imperial' ? 'ft' : 'm';

  if (squareGrid1to1) {
    const totalDistLin = Math.max(1, safeDistM * linearScale);
    const rawMinLin = rawMinM * linearScale;
    const rawMaxLin = rawMaxM * linearScale;
    const reliefLin = Math.max(0, rawMaxLin - rawMinLin);
    const minElevSpanLin = Math.max(reliefLin * 1.38, units === 'imperial' ? 20 : 10);

    // Single uniform pixels-per-foot (or pixels-per-meter) scale for both X and Y
    const pxPerLin = Math.min(availW / totalDistLin, availH / minElevSpanLin);
    const plotW = totalDistLin * pxPerLin;
    const plotH = availH;
    const plotLeft = availLeft + (availW - plotW) / 2;
    const plotTop = availTop;

    const elevSpanLin = plotH / pxPerLin;
    const extraLin = Math.max(0, elevSpanLin - reliefLin);
    const chartMinLin = rawMinLin - extraLin * 0.35;
    const chartMaxLin = chartMinLin + elevSpanLin;
    const chartMinM = chartMinLin / linearScale;
    const chartMaxM = chartMaxLin / linearScale;

    // Choose a single shared nice grid step for both horizontal and vertical gridlines
    const targetSquarePx = Math.min(availW / Math.max(6, targetXTicks), plotH / 3.2);
    const stepLin = niceStepFromRough(targetSquarePx / pxPerLin);

    const yTicksDisp: number[] = [];
    const yStart = Math.ceil(chartMinLin / stepLin) * stepLin;
    for (let v = yStart; v <= chartMaxLin + stepLin * 1e-6 && yTicksDisp.length < 40; v += stepLin) {
      yTicksDisp.push(Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(4)));
    }

    const xTicksDisp: number[] = [];
    for (let v = 0; v <= totalDistLin + stepLin * 1e-6 && xTicksDisp.length < 60; v += stepLin) {
      xTicksDisp.push(Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(4)));
    }

    const toX = (dM: number) => plotLeft + dM * linearScale * pxPerLin;
    const toY = (eM: number) => plotTop + plotH - (eM * linearScale - chartMinLin) * pxPerLin;

    return {
      plotLeft,
      plotTop,
      plotW,
      plotH,
      chartMinM,
      chartMaxM,
      yTicksDisp,
      xTicksDisp,
      xDivisorM: 1 / linearScale,
      xUnitLabel: yUnitLabel,
      yUnitLabel,
      verticalExaggeration: 1,
      squareGridStepDisp: stepLin,
      toX,
      toY,
    };
  }

  // Standard Auto Fit mode
  const eSpan = Math.max(10, rawMaxM - rawMinM);
  const chartMinM = rawMinM - eSpan * 0.1;
  const chartMaxM = rawMaxM + eSpan * 0.22;
  const plotLeft = availLeft;
  const plotTop = availTop;
  const plotW = availW;
  const plotH = availH;

  const pxPerMeterX = plotW / safeDistM;
  const pxPerMeterY = plotH / Math.max(1, chartMaxM - chartMinM);
  const verticalExaggeration = pxPerMeterY / Math.max(1e-9, pxPerMeterX);

  const yTicksDisp = buildTicks(chartMinM * linearScale, chartMaxM * linearScale, targetYTicks);

  const useMajorDist =
    units === 'imperial' ? safeDistM * FT_PER_M >= 5280 : safeDistM >= 1000;
  const xUnitLabel =
    units === 'imperial' ? (useMajorDist ? 'mi' : 'ft') : useMajorDist ? 'km' : 'm';
  const xDivisorM =
    units === 'imperial'
      ? useMajorDist
        ? 5280 / FT_PER_M
        : 1 / FT_PER_M
      : useMajorDist
        ? 1000
        : 1;
  const xTicksDisp = buildTicks(0, safeDistM / xDivisorM, targetXTicks);

  const toX = (dM: number) => plotLeft + (dM / safeDistM) * plotW;
  const toY = (eM: number) =>
    plotTop + plotH - ((eM - chartMinM) / Math.max(1, chartMaxM - chartMinM)) * plotH;

  return {
    plotLeft,
    plotTop,
    plotW,
    plotH,
    chartMinM,
    chartMaxM,
    yTicksDisp,
    xTicksDisp,
    xDivisorM,
    xUnitLabel,
    yUnitLabel,
    verticalExaggeration,
    squareGridStepDisp: null,
    toX,
    toY,
  };
}

function formatElev(elevM: number, units: UnitsSystem): string {
  if (units === 'imperial') return `${(elevM * FT_PER_M).toFixed(1)} ft`;
  return `${elevM.toFixed(1)} m`;
}

function formatElevShort(elevM: number, units: UnitsSystem): string {
  if (units === 'imperial') return `${Math.round(elevM * FT_PER_M)} ft`;
  return `${Math.round(elevM)} m`;
}

function formatDist(distM: number, units: UnitsSystem): string {
  if (units === 'imperial') {
    const ft = distM * FT_PER_M;
    return ft >= 5280 ? `${(ft / 5280).toFixed(2)} mi` : `${Math.round(ft)} ft`;
  }
  return distM >= 1000 ? `${(distM / 1000).toFixed(2)} km` : `${Math.round(distM)} m`;
}

function formatWgs84(lon: number, lat: number): string {
  const latH = lat >= 0 ? 'N' : 'S';
  const lonH = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(6)}°${latH}, ${Math.abs(lon).toFixed(6)}°${lonH}`;
}

function interpolateProfileAtDistance(
  samples: ProfileSample[],
  targetDistM: number
): ProfileSample & { slopePct: number } {
  const last = samples[samples.length - 1];
  const clamped = Math.max(0, Math.min(last.distanceM, targetDistM));

  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].distanceM <= clamped) lo = mid;
    else hi = mid;
  }

  const a = samples[lo];
  const b = samples[hi];
  const segD = Math.max(1e-6, b.distanceM - a.distanceM);
  const t = Math.max(0, Math.min(1, (clamped - a.distanceM) / segD));

  const elevationM = a.elevationM + (b.elevationM - a.elevationM) * t;
  const lon = a.lon + (b.lon - a.lon) * t;
  const lat = a.lat + (b.lat - a.lat) * t;
  const slopePct = ((b.elevationM - a.elevationM) / segD) * 100;

  return {
    distanceM: clamped,
    lon,
    lat,
    elevationM,
    slopePct,
  };
}

/**
 * Render a crisp high-resolution terrain profile chart onto an offscreen canvas for PDF embedding.
 * Includes distance axis, elevation axis, terrain shading, Start (A), End (B),
 * and every placed named point with non-overlapping callouts.
 */
function renderProfileChartToCanvas(
  samples: ProfileSample[],
  points: ProfilePoint[],
  units: UnitsSystem,
  widthPx: number,
  heightPx: number,
  squareGrid1to1 = false
): string {
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx || samples.length < 2) return '';

  const scale = widthPx / 1200;
  const padL = Math.round(92 * scale);
  const padR = Math.round(36 * scale);
  const padT = Math.round(48 * scale);
  const padB = Math.round(64 * scale);
  const availW = widthPx - padL - padR;
  const availH = heightPx - padT - padB;

  const totalDistM = Math.max(1, samples[samples.length - 1].distanceM);
  const rawMinE = Math.min(...samples.map((s) => s.elevationM));
  const rawMaxE = Math.max(...samples.map((s) => s.elevationM));

  const layout = computeProfileChartLayout({
    totalDistM,
    rawMinM: rawMinE,
    rawMaxM: rawMaxE,
    units,
    availLeft: padL,
    availTop: padT,
    availW,
    availH,
    squareGrid1to1,
    targetYTicks: 6,
    targetXTicks: 8,
  });

  const { plotLeft, plotTop, plotW, plotH, toX, toY } = layout;

  // Clean white cartographic chart background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, widthPx, heightPx);

  // Subtle plot background
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(plotLeft, plotTop, plotW, plotH);

  // Elevation horizontal gridlines & labels
  ctx.font = `${Math.round(14 * scale)}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const valDisp of layout.yTicksDisp) {
    const valM = units === 'imperial' ? valDisp / FT_PER_M : valDisp;
    const y = toY(valM);
    if (y < plotTop - 1 || y > plotTop + plotH + 1) continue;
    ctx.strokeStyle = squareGrid1to1 ? '#cbd5e1' : '#e2e8f0';
    ctx.lineWidth = Math.max(1, 1 * scale);
    ctx.beginPath();
    ctx.moveTo(plotLeft, y);
    ctx.lineTo(plotLeft + plotW, y);
    ctx.stroke();

    ctx.fillStyle = '#334155';
    ctx.fillText(
      `${Number.isInteger(valDisp) ? valDisp : valDisp.toFixed(1)}`,
      plotLeft - 10 * scale,
      y
    );
  }

  // Distance vertical gridlines & labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  let lastXLabelPx = -Infinity;
  const minXLabelGapPx = 56 * scale;
  for (const dDisp of layout.xTicksDisp) {
    const dM = dDisp * layout.xDivisorM;
    const x = toX(dM);
    if (x < plotLeft - 1 || x > plotLeft + plotW + 1) continue;
    ctx.strokeStyle = squareGrid1to1 ? '#cbd5e1' : '#e2e8f0';
    ctx.lineWidth = Math.max(1, 1 * scale);
    ctx.beginPath();
    ctx.moveTo(x, plotTop);
    ctx.lineTo(x, plotTop + plotH);
    ctx.stroke();

    if (x - lastXLabelPx >= minXLabelGapPx || dDisp === 0) {
      ctx.fillStyle = '#334155';
      const label =
        dDisp === 0 ? '0' : Number.isInteger(dDisp) ? String(dDisp) : dDisp.toFixed(2);
      ctx.fillText(label, x, plotTop + plotH + 10 * scale);
      lastXLabelPx = x;
    }
  }

  // Terrain fill gradient
  const grad = ctx.createLinearGradient(0, plotTop, 0, plotTop + plotH);
  grad.addColorStop(0, 'rgba(16, 185, 129, 0.36)');
  grad.addColorStop(1, 'rgba(16, 185, 129, 0.06)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(toX(0), plotTop + plotH);
  for (const s of samples) {
    ctx.lineTo(toX(s.distanceM), toY(s.elevationM));
  }
  ctx.lineTo(toX(totalDistM), plotTop + plotH);
  ctx.closePath();
  ctx.fill();

  const first = samples[0];
  const last = samples[samples.length - 1];

  // Terrain elevation polyline
  ctx.strokeStyle = '#059669';
  ctx.lineWidth = Math.max(2, 3 * scale);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  samples.forEach((s, idx) => {
    const x = toX(s.distanceM);
    const y = toY(s.elevationM);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Start (A) and End (B) endpoint markers
  const drawEndPin = (x: number, y: number, tag: string, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, 6.5 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * scale;
    ctx.stroke();

    ctx.font = `700 ${Math.round(13 * scale)}px sans-serif`;
    ctx.fillStyle = fill;
    ctx.textAlign = tag === 'A' ? 'left' : 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      tag === 'A' ? 'Start (A)' : 'End (B)',
      tag === 'A' ? x + 8 * scale : x - 8 * scale,
      Math.max(plotTop + 18 * scale, y - 10 * scale)
    );
  };

  drawEndPin(toX(0), toY(first.elevationM), 'A', '#059669');
  drawEndPin(toX(totalDistM), toY(last.elevationM), 'B', '#ea580c');

  // Placed named points with vertical reference lines & staggered labels
  const sortedPts = [...points].sort((a, b) => a.distanceM - b.distanceM);
  let lastLabelX = -Infinity;
  let staggerRow = 0;

  sortedPts.forEach((pt, idx) => {
    const px = toX(pt.distanceM);
    const py = toY(pt.elevationM);

    // Vertical station drop line
    ctx.save();
    ctx.strokeStyle = 'rgba(2, 132, 199, 0.55)';
    ctx.lineWidth = 1.5 * scale;
    ctx.setLineDash([4 * scale, 4 * scale]);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px, plotTop + plotH);
    ctx.stroke();
    ctx.restore();

    // Marker circle
    ctx.fillStyle = '#0284c7';
    ctx.beginPath();
    ctx.arc(px, py, 6.5 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * scale;
    ctx.stroke();

    // Stagger callout height if close horizontally to previous point
    if (px - lastLabelX < 130 * scale) {
      staggerRow = (staggerRow + 1) % 3;
    } else {
      staggerRow = 0;
    }
    lastLabelX = px;

    const labelText = `P${idx + 1}: ${pt.name}`;
    ctx.font = `600 ${Math.round(13 * scale)}px sans-serif`;
    const textW = ctx.measureText(labelText).width;
    const boxW = textW + 14 * scale;
    const boxH = 22 * scale;
    const labelY = Math.max(
      plotTop + 4 * scale,
      Math.min(py - (26 + staggerRow * 26) * scale, plotTop + plotH - boxH - 12 * scale)
    );
    const boxX = Math.max(plotLeft + 2, Math.min(plotLeft + plotW - boxW - 2, px - boxW / 2));

    // Leader stem to label box
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 1.2 * scale;
    ctx.beginPath();
    ctx.moveTo(px, py - 6.5 * scale);
    ctx.lineTo(px, labelY + boxH);
    ctx.stroke();

    // Label pill
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.roundRect(boxX, labelY, boxW, boxH, 4 * scale);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, boxX + boxW / 2, labelY + boxH / 2);
  });

  // Plot border frame
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.6 * scale;
  ctx.strokeRect(plotLeft, plotTop, plotW, plotH);

  // Axis Titles
  ctx.fillStyle = '#0f172a';
  ctx.font = `600 ${Math.round(15 * scale)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(
    `Distance Along Profile (${layout.xUnitLabel})`,
    plotLeft + plotW / 2,
    heightPx - 8 * scale
  );

  ctx.save();
  ctx.translate(Math.max(22 * scale, plotLeft - 70 * scale), plotTop + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(`Elevation (${layout.yUnitLabel})`, 0, 0);
  ctx.restore();

  // Scale badge (top-left inside header strip)
  ctx.font = `600 ${Math.round(12.5 * scale)}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = squareGrid1to1 ? '#059669' : '#475569';
  const scaleCaption = squareGrid1to1
    ? `1:1 True Scale · ${layout.squareGridStepDisp} ${layout.yUnitLabel} square grid`
    : `Auto Fit · ${layout.verticalExaggeration.toFixed(1)}× Vertical Scale`;
  ctx.fillText(scaleCaption, padL, padT * 0.48);

  // Compact Legend (top-right inside header strip)
  ctx.font = `500 ${Math.round(13 * scale)}px sans-serif`;
  ctx.textBaseline = 'middle';
  const legY = padT * 0.48;
  const items = [
    { color: '#059669', label: 'Terrain Surface', dash: false },
    { color: '#0284c7', label: 'Placed Points', dash: false, dot: true },
  ];
  let lx = padL + availW;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    const tw = ctx.measureText(it.label).width;
    lx -= tw;
    ctx.fillStyle = '#334155';
    ctx.textAlign = 'left';
    ctx.fillText(it.label, lx, legY);
    lx -= 26 * scale;
    if (it.dot) {
      ctx.fillStyle = it.color;
      ctx.beginPath();
      ctx.arc(lx + 10 * scale, legY, 4.5 * scale, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.save();
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2.5 * scale;
      if (it.dash) ctx.setLineDash([5 * scale, 3 * scale]);
      ctx.beginPath();
      ctx.moveTo(lx, legY);
      ctx.lineTo(lx + 20 * scale, legY);
      ctx.stroke();
      ctx.restore();
    }
    lx -= 18 * scale;
  }

  return canvas.toDataURL('image/png', 1.0);
}

export const TerrainProfileModal: React.FC<TerrainProfileModalProps> = ({
  projectName,
  samples,
  points,
  hoveredPoint,
  units,
  crs,
  sourceLabel = 'USGS 3DEP 1m DEM',
  onHoverPointChange,
  onAddPoint,
  onRenamePoint,
  onDeletePoint,
  onClearPoints,
  onSavePointsAsLayer,
  onStartNewProfile,
  onClearProfile,
  onClose,
}) => {
  const windowWidth = Math.min(820, typeof window !== 'undefined' ? window.innerWidth - 32 : 820);
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const h = typeof window !== 'undefined' ? window.innerHeight : 800;
    return {
      x: Math.max(16, Math.round((w - Math.min(820, w - 32)) / 2)),
      y: Math.max(56, h - 510),
    };
  });
  const [minimized, setMinimized] = useState(false);
  const [dragging, setDragging] = useState(false);

  // Hover & click-to-place point state
  const [hoverSlopePct, setHoverSlopePct] = useState<number>(0);
  const [newlyAddedPointId, setNewlyAddedPointId] = useState<string | null>(null);
  const pointInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const svgRef = useRef<SVGSVGElement>(null);

  // Chart scale mode: Auto Fit vs 1:1 True-Scale Square Grid
  const [squareGrid1to1, setSquareGrid1to1] = useState(false);

  // PDF print options
  const [showPrintPanel, setShowPrintPanel] = useState(false);
  const [pdfTitle, setPdfTitle] = useState('Terrain Elevation Profile');
  const [paperSize, setPaperSize] = useState<PaperSizeId>('Letter');
  const [orientation, setOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [pdfStatus, setPdfStatus] = useState<string | null>(null);

  // Focus newly created point name input automatically so user can type its name right away
  useEffect(() => {
    if (newlyAddedPointId && pointInputRefs.current[newlyAddedPointId]) {
      const inp = pointInputRefs.current[newlyAddedPointId];
      inp?.focus();
      inp?.select();
      setNewlyAddedPointId(null);
    }
  }, [newlyAddedPointId, points]);

  // Clear map hover indicator when window unmounts
  useEffect(() => {
    return () => {
      onHoverPointChange(null);
    };
  }, [onHoverPointChange]);

  const startDrag = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, select')) return;
    e.preventDefault();
    setDragging(true);
    const offsetX = e.clientX - pos.x;
    const offsetY = e.clientY - pos.y;

    const onMove = (ev: MouseEvent) => {
      const nextX = Math.max(
        -windowWidth + 160,
        Math.min(window.innerWidth - 160, ev.clientX - offsetX)
      );
      const nextY = Math.max(0, Math.min(window.innerHeight - 44, ev.clientY - offsetY));
      setPos({ x: nextX, y: nextY });
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Summary statistics
  const stats = useMemo(() => {
    if (samples.length < 2) {
      return {
        totalDistM: 1,
        minE: 0,
        maxE: 100,
        gainM: 0,
        lossM: 0,
      };
    }
    let minE = Infinity;
    let maxE = -Infinity;
    let gainM = 0;
    let lossM = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.elevationM < minE) minE = s.elevationM;
      if (s.elevationM > maxE) maxE = s.elevationM;
      if (i > 0) {
        const diff = s.elevationM - samples[i - 1].elevationM;
        if (diff > 0) gainM += diff;
        else lossM += -diff;
      }
    }
    return {
      totalDistM: Math.max(1, samples[samples.length - 1].distanceM),
      minE,
      maxE,
      gainM,
      lossM,
    };
  }, [samples]);

  const sortedPoints = useMemo(
    () => [...points].sort((a, b) => a.distanceM - b.distanceM),
    [points]
  );

  // SVG chart geometry constants (use exact viewBox aspect ratio on screen so 1 SVG px X === 1 SVG px Y)
  const svgW = 760;
  const svgH = squareGrid1to1 ? 260 : 215;
  const padL = 58;
  const padR = 18;
  const padT = 22;
  const padB = 34;
  const availPlotW = svgW - padL - padR;
  const availPlotH = svgH - padT - padB;

  const chartLayout = useMemo(
    () =>
      computeProfileChartLayout({
        totalDistM: stats.totalDistM,
        rawMinM: stats.minE,
        rawMaxM: stats.maxE,
        units,
        availLeft: padL,
        availTop: padT,
        availW: availPlotW,
        availH: availPlotH,
        squareGrid1to1,
        targetYTicks: 4,
        targetXTicks: 7,
      }),
    [stats.totalDistM, stats.minE, stats.maxE, units, padL, padT, availPlotW, availPlotH, squareGrid1to1]
  );

  const { plotLeft, plotTop, plotW, plotH, toX, toY } = chartLayout;

  const getDistanceFromMouseEvent = (e: React.MouseEvent<SVGSVGElement>): number | null => {
    const svg = svgRef.current;
    if (!svg || samples.length < 2) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const svgX = ((e.clientX - rect.left) / rect.width) * svgW;
    if (svgX < plotLeft - 6 || svgX > plotLeft + plotW + 6) return null;
    const frac = Math.max(0, Math.min(1, (svgX - plotLeft) / Math.max(1, plotW)));
    return frac * stats.totalDistM;
  };

  const handleChartMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const distM = getDistanceFromMouseEvent(e);
    if (distM === null) {
      onHoverPointChange(null);
      return;
    }
    const interp = interpolateProfileAtDistance(samples, distM);
    setHoverSlopePct(interp.slopePct);
    onHoverPointChange({
      distanceM: interp.distanceM,
      lon: interp.lon,
      lat: interp.lat,
      elevationM: interp.elevationM,
    });
  };

  const handleChartClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const distM = getDistanceFromMouseEvent(e);
    if (distM === null || samples.length < 2) return;
    const interp = interpolateProfileAtDistance(samples, distM);
    const id = `ppt-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const nextNum = points.length + 1;
    const newPt: ProfilePoint = {
      id,
      name: `Point ${nextNum}`,
      distanceM: interp.distanceM,
      elevationM: interp.elevationM,
      lon: interp.lon,
      lat: interp.lat,
    };
    onAddPoint(newPt);
    setNewlyAddedPointId(id);
  };

  // Export publication-grade multi-paper-size PDF with chart + coordinates table
  const handlePrintPdf = () => {
    if (samples.length < 2) return;
    const dims = PAPER_SIZES_MM[paperSize];
    const pageW = orientation === 'landscape' ? dims.h : dims.w;
    const pageH = orientation === 'landscape' ? dims.w : dims.h;
    const margin = Math.max(10, Math.min(18, Math.round(Math.min(pageW, pageH) * 0.045)));
    const contentW = pageW - margin * 2;

    const pdf = new jsPDF({
      orientation,
      unit: 'mm',
      format: [pageW, pageH],
    });

    // Header Title Block
    const headerH = 22;
    pdf.setFillColor(15, 23, 42);
    pdf.rect(margin, margin, contentW, headerH, 'F');

    pdf.setTextColor(248, 250, 252);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(Math.min(18, Math.max(12, pageW * 0.045)));
    pdf.text(pdfTitle.trim() || 'Terrain Elevation Profile', margin + 5, margin + 8.5);

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    pdf.setTextColor(203, 213, 225);
    pdf.text(
      `Project: ${projectName}   |   CRS: ${crs}   |   Source: ${sourceLabel}   |   Date: ${new Date().toLocaleDateString()}`,
      margin + 5,
      margin + 14.5
    );
    pdf.text(
      `Total Length: ${formatDist(stats.totalDistM, units)}   |   Min / Max Elev: ${formatElev(stats.minE, units)} / ${formatElev(stats.maxE, units)}   |   Gain / Loss: +${formatElevShort(stats.gainM, units)} / -${formatElevShort(stats.lossM, units)}   |   Grid: ${squareGrid1to1 ? '1:1 True Scale' : 'Auto Fit'}`,
      margin + 5,
      margin + 19.3
    );

    // High-resolution Profile Cross-Section Chart (exact pixel-to-mm aspect ratio for 1:1 grid accuracy)
    const chartTop = margin + headerH + 5;
    const chartH = Math.min(
      orientation === 'landscape' ? pageH * 0.46 : pageH * 0.36,
      Math.max(72, contentW * (squareGrid1to1 ? 0.38 : 0.34))
    );
    const chartPxW = 1800;
    const chartPxH = Math.round((chartH / contentW) * chartPxW);
    const chartDataUrl = renderProfileChartToCanvas(
      samples,
      sortedPoints,
      units,
      chartPxW,
      chartPxH,
      squareGrid1to1
    );

    if (chartDataUrl) {
      pdf.setDrawColor(148, 163, 184);
      pdf.setLineWidth(0.3);
      pdf.addImage(chartDataUrl, 'PNG', margin, chartTop, contentW, chartH);
      pdf.rect(margin, chartTop, contentW, chartH, 'S');
    }

    // Station & Coordinate Schedule Table (Start, Placed Points, End)
    const first = samples[0];
    const last = samples[samples.length - 1];
    type TableRow = {
      station: string;
      name: string;
      dist: string;
      elev: string;
      projCoord: string;
      wgsCoord: string;
      kind: 'start' | 'point' | 'end';
    };

    const rows: TableRow[] = [
      {
        station: 'A (Start)',
        name: 'Profile Beginning',
        dist: formatDist(0, units),
        elev: formatElev(first.elevationM, units),
        projCoord: formatCoordinate([first.lon, first.lat], crs),
        wgsCoord: formatWgs84(first.lon, first.lat),
        kind: 'start',
      },
      ...sortedPoints.map((pt, idx) => ({
        station: `P${idx + 1}`,
        name: pt.name || `Point ${idx + 1}`,
        dist: formatDist(pt.distanceM, units),
        elev: formatElev(pt.elevationM, units),
        projCoord: formatCoordinate([pt.lon, pt.lat], crs),
        wgsCoord: formatWgs84(pt.lon, pt.lat),
        kind: 'point' as const,
      })),
      {
        station: 'B (End)',
        name: 'Profile End',
        dist: formatDist(last.distanceM, units),
        elev: formatElev(last.elevationM, units),
        projCoord: formatCoordinate([last.lon, last.lat], crs),
        wgsCoord: formatWgs84(last.lon, last.lat),
        kind: 'end',
      },
    ];

    let curY = chartTop + chartH + 7;
    pdf.setTextColor(15, 23, 42);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(10);
    pdf.text(
      `Profile Stations & Point Coordinates (${sortedPoints.length} placed ${sortedPoints.length === 1 ? 'point' : 'points'})`,
      margin,
      curY
    );
    curY += 3;

    const colWidths = [
      contentW * 0.1,
      contentW * 0.21,
      contentW * 0.13,
      contentW * 0.12,
      contentW * 0.24,
      contentW * 0.2,
    ];
    const colTitles = [
      'Station',
      'Point Name',
      'Distance',
      'Elevation',
      `Coordinates (${crs})`,
      'WGS84 (Lat, Lon)',
    ];

    const drawTableHeader = (yPos: number) => {
      pdf.setFillColor(30, 41, 59);
      pdf.rect(margin, yPos, contentW, 6.8, 'F');
      pdf.setTextColor(248, 250, 252);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8);
      let x = margin;
      colTitles.forEach((title, idx) => {
        pdf.text(title, x + 2, yPos + 4.6);
        x += colWidths[idx];
      });
      return yPos + 6.8;
    };

    curY = drawTableHeader(curY);
    const rowH = 6.2;

    rows.forEach((r, rowIdx) => {
      if (curY + rowH > pageH - margin - 6) {
        pdf.addPage([pageW, pageH], orientation);
        curY = margin;
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(9.5);
        pdf.setTextColor(15, 23, 42);
        pdf.text(`${pdfTitle} — Station Coordinates (continued)`, margin, curY + 4);
        curY = drawTableHeader(curY + 7);
      }

      if (r.kind === 'start') {
        pdf.setFillColor(236, 253, 245);
        pdf.rect(margin, curY, contentW, rowH, 'F');
      } else if (r.kind === 'end') {
        pdf.setFillColor(255, 247, 237);
        pdf.rect(margin, curY, contentW, rowH, 'F');
      } else if (rowIdx % 2 === 1) {
        pdf.setFillColor(248, 250, 252);
        pdf.rect(margin, curY, contentW, rowH, 'F');
      }

      pdf.setDrawColor(226, 232, 240);
      pdf.setLineWidth(0.2);
      pdf.rect(margin, curY, contentW, rowH, 'S');

      const cells = [r.station, r.name, r.dist, r.elev, r.projCoord, r.wgsCoord];
      let x = margin;
      cells.forEach((txt, cIdx) => {
        pdf.setFont('helvetica', cIdx === 0 || cIdx === 1 ? 'bold' : 'normal');
        pdf.setFontSize(7.6);
        if (r.kind === 'start' && cIdx === 0) pdf.setTextColor(5, 150, 105);
        else if (r.kind === 'end' && cIdx === 0) pdf.setTextColor(234, 88, 12);
        else pdf.setTextColor(15, 23, 42);
        const clipped = pdf.splitTextToSize(txt, colWidths[cIdx] - 3)[0] ?? txt;
        pdf.text(clipped, x + 2, curY + 4.2);
        x += colWidths[cIdx];
      });
      curY += rowH;
    });

    // Footer bar on last page
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.2);
    pdf.setTextColor(100, 116, 139);
    pdf.text(
      `Generated by TopoPress GIS · Paper: ${paperSize} (${orientation}) · ${crs}`,
      margin,
      pageH - Math.max(5, margin * 0.45)
    );

    const slug =
      (pdfTitle || projectName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
      'terrain-profile';
    pdf.save(`${slug}-${paperSize.toLowerCase()}.pdf`);
    setPdfStatus(`Saved ${slug}-${paperSize.toLowerCase()}.pdf (${paperSize} ${orientation})`);
  };

  if (samples.length < 2) return null;

  const first = samples[0];
  const last = samples[samples.length - 1];
  const terrainPts = samples
    .map((s) => `${toX(s.distanceM).toFixed(1)},${toY(s.elevationM).toFixed(1)}`)
    .join(' ');
  const areaPts = `${toX(0)},${plotTop + plotH} ${terrainPts} ${toX(stats.totalDistM)},${plotTop + plotH}`;

  return (
    <div
      style={{ left: pos.x, top: pos.y, width: windowWidth }}
      className="fixed z-40 rounded-md bg-white dark:bg-[#141b25] border border-slate-300 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden select-none"
    >
      {/* Draggable Title Bar */}
      <div
        onMouseDown={startDrag}
        className={`px-3 py-2 flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#1a2230] ${
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripHorizontal className="w-4 h-4 text-slate-400 shrink-0" />
          <Activity className="w-4 h-4 text-emerald-500 shrink-0" />
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
            Terrain Elevation Profile
          </span>
          <span className="hidden sm:inline text-[10.5px] font-mono text-slate-500 dark:text-slate-400 truncate">
            · {sourceLabel} · {formatDist(stats.totalDistM, units)}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setSquareGrid1to1((v) => !v)}
            title="Toggle 1:1 true-scale square grid so vertical and horizontal grid intervals have equal spacing and slopes render at their true steepness"
            className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 border transition-colors ${
              squareGrid1to1
                ? 'bg-emerald-600 text-white border-emerald-500'
                : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            <Grid2x2 className="w-3.5 h-3.5" />
            <span>1:1 Grid</span>
          </button>
          <button
            type="button"
            onClick={() => setShowPrintPanel((v) => !v)}
            title="Print Profile to PDF"
            className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 border transition-colors ${
              showPrintPanel
                ? 'bg-emerald-600 text-white border-emerald-500'
                : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print PDF</span>
          </button>
          <button
            type="button"
            onClick={onStartNewProfile}
            title="Draw a New Profile Line on Map"
            className="px-2 py-1 rounded text-[11px] font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            New Line
          </button>
          <button
            type="button"
            onClick={() => setMinimized((m) => !m)}
            title={minimized ? 'Expand Profile Window' : 'Minimize Profile Window'}
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            {minimized ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Hide Profile Window"
            className="p-1 rounded text-slate-500 hover:text-rose-500 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {!minimized && (
        <div className="p-3 space-y-2.5 text-xs">
          {/* Print to PDF Controls Bar (toggled via Print PDF button) */}
          {showPrintPanel && (
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-900/90 border border-emerald-500/40 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <label className="sm:col-span-5 block space-y-0.5">
                  <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-300">
                    Sheet Title
                  </span>
                  <input
                    type="text"
                    value={pdfTitle}
                    onChange={(e) => setPdfTitle(e.target.value)}
                    className="w-full px-2 py-1 rounded text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  />
                </label>

                <label className="sm:col-span-3 block space-y-0.5">
                  <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-300">
                    Paper Size
                  </span>
                  <select
                    value={paperSize}
                    onChange={(e) => setPaperSize(e.target.value as PaperSizeId)}
                    className="w-full px-2 py-1 rounded text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    {(Object.keys(PAPER_SIZES_MM) as PaperSizeId[]).map((sz) => (
                      <option key={sz} value={sz}>
                        {PAPER_SIZES_MM[sz].label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="sm:col-span-2 block space-y-0.5">
                  <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-300">
                    Orientation
                  </span>
                  <select
                    value={orientation}
                    onChange={(e) =>
                      setOrientation(e.target.value as 'landscape' | 'portrait')
                    }
                    className="w-full px-2 py-1 rounded text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                  >
                    <option value="landscape">Landscape</option>
                    <option value="portrait">Portrait</option>
                  </select>
                </label>

                <div className="sm:col-span-2">
                  <button
                    type="button"
                    onClick={handlePrintPdf}
                    className="w-full px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold flex items-center justify-center gap-1"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Export</span>
                  </button>
                </div>
              </div>
              {pdfStatus && (
                <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {pdfStatus}
                </div>
              )}
            </div>
          )}

          {/* Live Hover Telemetry Readout Strip */}
          <div className="px-2.5 py-1.5 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
            {hoveredPoint ? (
              <>
                <div className="flex flex-wrap items-center gap-3 text-slate-800 dark:text-slate-100">
                  <span className="flex items-center gap-1 text-sky-600 dark:text-sky-400 font-semibold">
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>Dist: {formatDist(hoveredPoint.distanceM, units)}</span>
                  </span>
                  <span>Elev: {formatElev(hoveredPoint.elevationM, units)}</span>
                  <span>Grade: {hoverSlopePct >= 0 ? '+' : ''}{hoverSlopePct.toFixed(1)}%</span>
                </div>
                <span className="text-slate-500 dark:text-slate-400 truncate">
                  {formatCoordinate([hoveredPoint.lon, hoveredPoint.lat], crs)}
                </span>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
                  <span>Min: {formatElev(stats.minE, units)}</span>
                  <span>Max: {formatElev(stats.maxE, units)}</span>
                  <span>
                    Gain/Loss: +{formatElevShort(stats.gainM, units)} / -{formatElevShort(stats.lossM, units)}
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  <span
                    className={`text-[10.5px] font-mono ${
                      squareGrid1to1
                        ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {squareGrid1to1
                      ? `1:1 Square Grid (${chartLayout.squareGridStepDisp} ${chartLayout.yUnitLabel})`
                      : `Auto Fit (${chartLayout.verticalExaggeration.toFixed(1)}× VE)`}
                  </span>
                  <span className="hidden md:inline text-emerald-600 dark:text-emerald-400 font-sans text-[11px]">
                    Click chart to place &amp; name a point
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Interactive SVG Terrain Elevation Cross-Section Chart */}
          <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0d131c] overflow-hidden">
            <svg
              ref={svgRef}
              width={svgW}
              height={svgH}
              viewBox={`0 0 ${svgW} ${svgH}`}
              preserveAspectRatio="xMidYMid meet"
              onMouseMove={handleChartMouseMove}
              onMouseLeave={() => onHoverPointChange(null)}
              onClick={handleChartClick}
              className="w-full h-auto block cursor-crosshair"
            >
              {/* Horizontal elevation gridlines */}
              {chartLayout.yTicksDisp.map((valDisp) => {
                const valM = units === 'imperial' ? valDisp / FT_PER_M : valDisp;
                const y = toY(valM);
                if (y < plotTop - 1 || y > plotTop + plotH + 1) return null;
                return (
                  <g key={`y-${valDisp}`}>
                    <line
                      x1={plotLeft}
                      y1={y}
                      x2={plotLeft + plotW}
                      y2={y}
                      stroke="currentColor"
                      className={
                        squareGrid1to1
                          ? 'text-slate-300/90 dark:text-slate-700/90'
                          : 'text-slate-200 dark:text-slate-800'
                      }
                      strokeWidth="1"
                    />
                    <text
                      x={plotLeft - 6}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-slate-500 dark:fill-slate-400"
                      fontSize="10"
                      fontFamily="ui-monospace, monospace"
                    >
                      {Number.isInteger(valDisp) ? valDisp : valDisp.toFixed(0)}
                    </text>
                  </g>
                );
              })}

              {/* Vertical distance gridlines */}
              {(() => {
                let lastLabelX = -Infinity;
                return chartLayout.xTicksDisp.map((dDisp) => {
                  const x = toX(dDisp * chartLayout.xDivisorM);
                  if (x < plotLeft - 1 || x > plotLeft + plotW + 1) return null;
                  const showLabel = dDisp === 0 || x - lastLabelX >= 38;
                  if (showLabel) lastLabelX = x;
                  return (
                    <g key={`x-${dDisp}`}>
                      <line
                        x1={x}
                        y1={plotTop}
                        x2={x}
                        y2={plotTop + plotH}
                        stroke="currentColor"
                        className={
                          squareGrid1to1
                            ? 'text-slate-300/90 dark:text-slate-700/90'
                            : 'text-slate-200 dark:text-slate-800'
                        }
                        strokeWidth="1"
                      />
                      {showLabel && (
                        <text
                          x={x}
                          y={plotTop + plotH + 14}
                          textAnchor="middle"
                          className="fill-slate-500 dark:fill-slate-400"
                          fontSize="10"
                          fontFamily="ui-monospace, monospace"
                        >
                          {dDisp === 0 ? '0' : Number.isInteger(dDisp) ? dDisp : dDisp.toFixed(1)}
                        </text>
                      )}
                    </g>
                  );
                });
              })()}

              {/* Axis unit annotations */}
              <text
                x={Math.max(8, plotLeft - 48)}
                y={plotTop - 8}
                className="fill-slate-500 dark:fill-slate-400"
                fontSize="9.5"
                fontWeight="600"
              >
                Elev ({chartLayout.yUnitLabel})
              </text>
              <text
                x={plotLeft + plotW / 2}
                y={svgH - 4}
                textAnchor="middle"
                className="fill-slate-500 dark:fill-slate-400"
                fontSize="9.5"
                fontWeight="600"
              >
                Distance Along Line ({chartLayout.xUnitLabel})
              </text>

              {/* Terrain shaded area & surface stroke */}
              <polygon points={areaPts} fill="rgba(16, 185, 129, 0.22)" />
              <polyline
                points={terrainPts}
                fill="none"
                stroke="#10b981"
                strokeWidth="2.2"
                strokeLinejoin="round"
              />

              {/* Plot border */}
              <rect
                x={plotLeft}
                y={plotTop}
                width={plotW}
                height={plotH}
                fill="none"
                stroke="currentColor"
                className="text-slate-300 dark:text-slate-700"
                strokeWidth="1"
              />

              {/* Start (A) & End (B) Endpoint Dots */}
              <circle cx={toX(0)} cy={toY(first.elevationM)} r="4.5" fill="#10b981" stroke="#0f172a" strokeWidth="1.5" />
              <text x={toX(0) + 6} y={Math.max(plotTop + 11, toY(first.elevationM) - 6)} fontSize="10" fontWeight="700" fill="#10b981">
                A
              </text>
              <circle
                cx={toX(stats.totalDistM)}
                cy={toY(last.elevationM)}
                r="4.5"
                fill="#f97316"
                stroke="#0f172a"
                strokeWidth="1.5"
              />
              <text
                x={toX(stats.totalDistM) - 12}
                y={Math.max(plotTop + 11, toY(last.elevationM) - 6)}
                fontSize="10"
                fontWeight="700"
                fill="#f97316"
              >
                B
              </text>

              {/* Placed Named Points */}
              {sortedPoints.map((pt, idx) => {
                const px = toX(pt.distanceM);
                const py = toY(pt.elevationM);
                const labelY = Math.max(plotTop + 12, py - 14 - (idx % 2) * 14);
                return (
                  <g key={pt.id}>
                    <line
                      x1={px}
                      y1={py}
                      x2={px}
                      y2={plotTop + plotH}
                      stroke="#38bdf8"
                      strokeWidth="1.1"
                      strokeDasharray="3 3"
                    />
                    <circle cx={px} cy={py} r="5" fill="#0ea5e9" stroke="#ffffff" strokeWidth="1.5" />
                    <text
                      x={px}
                      y={labelY}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="700"
                      className="fill-sky-600 dark:fill-sky-300"
                    >
                      P{idx + 1}: {pt.name}
                    </text>
                  </g>
                );
              })}

              {/* Interactive Hover Crosshair */}
              {hoveredPoint && (
                <g pointerEvents="none">
                  <line
                    x1={toX(hoveredPoint.distanceM)}
                    y1={plotTop}
                    x2={toX(hoveredPoint.distanceM)}
                    y2={plotTop + plotH}
                    stroke="#38bdf8"
                    strokeWidth="1.2"
                  />
                  <line
                    x1={plotLeft}
                    y1={toY(hoveredPoint.elevationM)}
                    x2={plotLeft + plotW}
                    y2={toY(hoveredPoint.elevationM)}
                    stroke="#38bdf8"
                    strokeWidth="0.9"
                    strokeDasharray="3 3"
                    opacity="0.65"
                  />
                  <circle
                    cx={toX(hoveredPoint.distanceM)}
                    cy={toY(hoveredPoint.elevationM)}
                    r="5.5"
                    fill="#38bdf8"
                    stroke="#0f172a"
                    strokeWidth="2"
                  />
                </g>
              )}
            </svg>
          </div>

          {/* Stations & Named Points Table */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100 text-[11.5px]">
                <MapPin className="w-3.5 h-3.5 text-sky-500" />
                <span>Stations &amp; Placed Points ({sortedPoints.length})</span>
              </div>
              <div className="flex items-center gap-2">
                {onSavePointsAsLayer && (
                  <button
                    type="button"
                    onClick={onSavePointsAsLayer}
                    title="Save Start, Placed Points, and End as a Point Vector Layer"
                    className="px-2 py-0.5 rounded text-[11px] font-medium border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-1"
                  >
                    <Layers className="w-3 h-3 text-emerald-500" />
                    <span>Save as Layer</span>
                  </button>
                )}
                {sortedPoints.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearPoints}
                    className="text-[11px] text-slate-500 hover:text-rose-500"
                  >
                    Clear Points
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClearProfile}
                  className="text-[11px] text-slate-500 hover:text-rose-500"
                >
                  Clear Profile
                </button>
              </div>
            </div>

            <div className="max-h-40 overflow-y-auto rounded border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/80 text-[11px]">
              {/* Start Point A */}
              <div
                onMouseEnter={() => onHoverPointChange(first)}
                onMouseLeave={() => onHoverPointChange(null)}
                className="px-2.5 py-1.5 flex items-center gap-2 bg-emerald-50/60 dark:bg-emerald-950/20"
              >
                <span className="w-8 font-mono font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                  A
                </span>
                <span className="flex-1 font-medium text-slate-800 dark:text-slate-100 truncate">
                  Beginning (Start)
                </span>
                <span className="w-16 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                  {formatDist(0, units)}
                </span>
                <span className="w-18 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 shrink-0">
                  {formatElev(first.elevationM, units)}
                </span>
                <span className="hidden md:inline w-44 text-right font-mono tabular-nums text-[10px] text-slate-500 dark:text-slate-400 truncate shrink-0">
                  {formatCoordinate([first.lon, first.lat], crs)}
                </span>
                <span className="w-5 shrink-0" />
              </div>

              {/* Placed Named Points */}
              {sortedPoints.map((pt, idx) => (
                <div
                  key={pt.id}
                  onMouseEnter={() =>
                    onHoverPointChange({
                      distanceM: pt.distanceM,
                      lon: pt.lon,
                      lat: pt.lat,
                      elevationM: pt.elevationM,
                    })
                  }
                  onMouseLeave={() => onHoverPointChange(null)}
                  className="px-2.5 py-1 flex items-center gap-2 hover:bg-sky-50/60 dark:hover:bg-sky-950/20"
                >
                  <span className="w-8 font-mono font-bold text-sky-600 dark:text-sky-400 shrink-0">
                    P{idx + 1}
                  </span>
                  <input
                    ref={(el) => {
                      pointInputRefs.current[pt.id] = el;
                    }}
                    type="text"
                    value={pt.name}
                    onChange={(e) => onRenamePoint(pt.id, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                    placeholder={`Point ${idx + 1}`}
                    className="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-sky-500"
                  />
                  <span className="w-16 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                    {formatDist(pt.distanceM, units)}
                  </span>
                  <span className="w-18 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 shrink-0">
                    {formatElev(pt.elevationM, units)}
                  </span>
                  <span className="hidden md:inline w-44 text-right font-mono tabular-nums text-[10px] text-slate-500 dark:text-slate-400 truncate shrink-0">
                    {formatCoordinate([pt.lon, pt.lat], crs)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onDeletePoint(pt.id)}
                    title="Remove Point"
                    className="w-5 p-0.5 text-slate-400 hover:text-rose-500 flex items-center justify-center shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}

              {/* End Point B */}
              <div
                onMouseEnter={() => onHoverPointChange(last)}
                onMouseLeave={() => onHoverPointChange(null)}
                className="px-2.5 py-1.5 flex items-center gap-2 bg-orange-50/60 dark:bg-orange-950/20"
              >
                <span className="w-8 font-mono font-bold text-orange-600 dark:text-orange-400 shrink-0">
                  B
                </span>
                <span className="flex-1 font-medium text-slate-800 dark:text-slate-100 truncate">
                  End
                </span>
                <span className="w-16 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                  {formatDist(last.distanceM, units)}
                </span>
                <span className="w-18 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 shrink-0">
                  {formatElev(last.elevationM, units)}
                </span>
                <span className="hidden md:inline w-44 text-right font-mono tabular-nums text-[10px] text-slate-500 dark:text-slate-400 truncate shrink-0">
                  {formatCoordinate([last.lon, last.lat], crs)}
                </span>
                <span className="w-5 shrink-0" />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
