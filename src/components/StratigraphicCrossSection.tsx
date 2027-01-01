import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, MapPin } from 'lucide-react';
import type { UnitsSystem } from '../gis/types';
import {
  M_TO_FT,
  type DrillholeCollar,
  type DrillholeDataset,
  type StrataInterval,
} from '../gis/miningGeology';

interface StratigraphicCrossSectionProps {
  dataset: DrillholeDataset;
  units: UnitsSystem;
  onAddSectionLineToMap?: (orderedHoles: DrillholeCollar[]) => void;
}

type OrderMode = 'west-east' | 'south-north' | 'nw-se' | 'custom';

function haversineM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export const StratigraphicCrossSection: React.FC<StratigraphicCrossSectionProps> = ({
  dataset,
  units,
  onAddSectionLineToMap,
}) => {
  const [orderMode, setOrderMode] = useState<OrderMode>('west-east');
  const [customHoleIds, setCustomHoleIds] = useState<string[]>(() =>
    dataset.holes.slice(0, Math.min(8, dataset.holes.length)).map((h) => h.holeId)
  );
  const [exaggeration, setExaggeration] = useState<number>(5);
  const [showWaste, setShowWaste] = useState<boolean>(true);
  const [hoverInfo, setHoverInfo] = useState<{
    holeId: string;
    distM: number;
    collarElevM: number;
    intervals: StrataInterval[];
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);

  const orderedHoles = useMemo(() => {
    const holes = [...dataset.holes];
    if (holes.length === 0) return [];
    if (orderMode === 'west-east') {
      // Pick up to 10 holes spanning West -> East (preferring middle-latitude row when gridded)
      holes.sort((a, b) => a.lon - b.lon);
      if (holes.length <= 10) return holes;
      const midLat = holes.reduce((s, h) => s + h.lat, 0) / holes.length;
      const latSpan = Math.max(
        1e-5,
        Math.max(...holes.map((h) => h.lat)) - Math.min(...holes.map((h) => h.lat))
      );
      const band = holes.filter((h) => Math.abs(h.lat - midLat) <= latSpan * 0.35);
      return (band.length >= 3 ? band : holes.slice(0, 10)).sort((a, b) => a.lon - b.lon);
    }
    if (orderMode === 'south-north') {
      holes.sort((a, b) => a.lat - b.lat);
      if (holes.length <= 10) return holes;
      const midLon = holes.reduce((s, h) => s + h.lon, 0) / holes.length;
      const lonSpan = Math.max(
        1e-5,
        Math.max(...holes.map((h) => h.lon)) - Math.min(...holes.map((h) => h.lon))
      );
      const band = holes.filter((h) => Math.abs(h.lon - midLon) <= lonSpan * 0.35);
      return (band.length >= 3 ? band : holes.slice(0, 10)).sort((a, b) => a.lat - b.lat);
    }
    if (orderMode === 'nw-se') {
      const sorted = holes.sort((a, b) => a.lon - a.lat - (b.lon - b.lat));
      return sorted.slice(0, Math.min(10, sorted.length));
    }
    const map = new Map(holes.map((h) => [h.holeId, h]));
    return customHoleIds.map((id) => map.get(id)).filter((h): h is DrillholeCollar => Boolean(h));
  }, [dataset.holes, orderMode, customHoleIds]);

  const stations = useMemo(() => {
    const out: Array<{ hole: DrillholeCollar; distM: number; intervals: StrataInterval[] }> = [];
    let cumDist = 0;
    for (let i = 0; i < orderedHoles.length; i++) {
      const h = orderedHoles[i];
      if (i > 0) {
        cumDist += haversineM(orderedHoles[i - 1].lon, orderedHoles[i - 1].lat, h.lon, h.lat);
      }
      const ivs = dataset.intervals
        .filter((iv) => iv.holeId === h.holeId)
        .sort((a, b) => a.fromDepthM - b.fromDepthM);
      out.push({ hole: h, distM: cumDist, intervals: ivs });
    }
    return out;
  }, [orderedHoles, dataset.intervals]);

  const isImp = units === 'imperial';
  const lenFactor = isImp ? M_TO_FT : 1;
  const lenUnit = isImp ? 'ft' : 'm';

  const layoutRef = useRef<{
    padL: number;
    padR: number;
    padT: number;
    padB: number;
    plotW: number;
    plotH: number;
    totalDistM: number;
    minElevM: number;
    maxElevM: number;
  }>({
    padL: 64,
    padR: 28,
    padT: 42,
    padB: 46,
    plotW: 700,
    plotH: 300,
    totalDistM: 1000,
    minElevM: 0,
    maxElevM: 100,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = 880;
    const height = 400;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);

    if (stations.length < 2) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Select at least 2 drillholes to render a stratigraphic cross-section.', width / 2, height / 2);
      ctx.restore();
      return;
    }

    const padL = 68;
    const padR = 28;
    const padT = 44;
    const padB = 46;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const totalDistM = Math.max(10, stations[stations.length - 1].distM);
    let minElevM = Infinity;
    let maxElevM = -Infinity;
    for (const st of stations) {
      maxElevM = Math.max(maxElevM, st.hole.collarElevM);
      minElevM = Math.min(minElevM, st.hole.collarElevM - st.hole.totalDepthM);
      for (const iv of st.intervals) {
        maxElevM = Math.max(maxElevM, iv.topElevM);
        minElevM = Math.min(minElevM, iv.bottomElevM);
      }
    }
    const rawSpan = Math.max(10, maxElevM - minElevM);
    // Apply vertical exaggeration relative to distance span
    const baseSpanForTrueScale = (totalDistM * plotH) / Math.max(1, plotW);
    const effectiveElevSpan = Math.max(rawSpan * 1.18, baseSpanForTrueScale / Math.max(1, exaggeration));
    const midElev = (maxElevM + minElevM) * 0.5;
    const viewMinElev = midElev - effectiveElevSpan * 0.5;
    const viewMaxElev = midElev + effectiveElevSpan * 0.5;

    layoutRef.current = {
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      totalDistM,
      minElevM: viewMinElev,
      maxElevM: viewMaxElev,
    };

    const toX = (distM: number) => padL + (distM / totalDistM) * plotW;
    const toY = (elevM: number) =>
      padT + ((viewMaxElev - elevM) / Math.max(1e-6, viewMaxElev - viewMinElev)) * plotH;

    // Gridlines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    const yTicks = 6;
    ctx.font = '10.5px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    for (let i = 0; i <= yTicks; i++) {
      const f = i / yTicks;
      const elev = viewMaxElev - f * (viewMaxElev - viewMinElev);
      const py = padT + f * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.fillText(`${Math.round(elev * lenFactor)} ${lenUnit}`, padL - 8, py + 3.5);
    }

    const xTicks = 5;
    ctx.textAlign = 'center';
    for (let i = 0; i <= xTicks; i++) {
      const f = i / xTicks;
      const dist = f * totalDistM;
      const px = padL + f * plotW;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.fillText(`${Math.round(dist * lenFactor).toLocaleString()} ${lenUnit}`, px, padT + plotH + 18);
    }

    // Clip to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // Subtle overburden / host rock fill below surface collar profile
    if (showWaste) {
      ctx.beginPath();
      ctx.moveTo(toX(stations[0].distM), toY(viewMinElev));
      for (const st of stations) {
        ctx.lineTo(toX(st.distM), toY(st.hole.collarElevM));
      }
      ctx.lineTo(toX(stations[stations.length - 1].distM), toY(viewMinElev));
      ctx.closePath();
      ctx.fillStyle = 'rgba(71, 85, 105, 0.25)';
      ctx.fill();
    }

    // Draw correlated key strata polygons between adjacent drillholes
    const strataToDraw = dataset.strataOrder.filter((s) => s.isKeyStrata);
    for (const seam of strataToDraw) {
      for (let i = 0; i < stations.length - 1; i++) {
        const stA = stations[i];
        const stB = stations[i + 1];
        const ivsA = stA.intervals.filter((iv) => iv.strataName === seam.name);
        const ivsB = stB.intervals.filter((iv) => iv.strataName === seam.name);
        if (ivsA.length === 0 && ivsB.length === 0) continue;

        const xA = toX(stA.distM);
        const xB = toX(stB.distM);

        let topA: number;
        let botA: number;
        let topB: number;
        let botB: number;

        if (ivsA.length > 0 && ivsB.length > 0) {
          topA = Math.max(...ivsA.map((iv) => iv.topElevM));
          botA = Math.min(...ivsA.map((iv) => iv.bottomElevM));
          topB = Math.max(...ivsB.map((iv) => iv.topElevM));
          botB = Math.min(...ivsB.map((iv) => iv.bottomElevM));
        } else if (ivsA.length > 0) {
          // Pinch-out toward B
          topA = Math.max(...ivsA.map((iv) => iv.topElevM));
          botA = Math.min(...ivsA.map((iv) => iv.bottomElevM));
          const mid = (topA + botA) * 0.5;
          topB = mid;
          botB = mid;
        } else {
          // Pinch-out from A into B
          topB = Math.max(...ivsB.map((iv) => iv.topElevM));
          botB = Math.min(...ivsB.map((iv) => iv.bottomElevM));
          const mid = (topB + botB) * 0.5;
          topA = mid;
          botA = mid;
        }

        ctx.beginPath();
        ctx.moveTo(xA, toY(topA));
        ctx.lineTo(xB, toY(topB));
        ctx.lineTo(xB, toY(botB));
        ctx.lineTo(xA, toY(botA));
        ctx.closePath();

        ctx.fillStyle = `${seam.color}cc`;
        ctx.fill();
        ctx.strokeStyle = seam.color;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }

    // Surface topography line connecting collars
    ctx.beginPath();
    stations.forEach((st, idx) => {
      const px = toX(st.distM);
      const py = toY(st.hole.collarElevM);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Vertical drillhole sticks
    for (const st of stations) {
      const px = toX(st.distM);
      const yTop = toY(st.hole.collarElevM);
      const yBot = toY(st.hole.collarElevM - st.hole.totalDepthM);

      ctx.strokeStyle =
        hoverInfo?.holeId === st.hole.holeId ? '#facc15' : 'rgba(226, 232, 240, 0.72)';
      ctx.lineWidth = hoverInfo?.holeId === st.hole.holeId ? 2.4 : 1.3;
      ctx.beginPath();
      ctx.moveTo(px, yTop);
      ctx.lineTo(px, yBot);
      ctx.stroke();

      // Collar marker
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(px, yTop, 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Bottom-of-hole tick
      ctx.beginPath();
      ctx.moveTo(px - 4, yBot);
      ctx.lineTo(px + 4, yBot);
      ctx.stroke();
    }

    ctx.restore();

    // Plot border
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Drillhole collar ID labels along top
    ctx.font = '600 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    for (const st of stations) {
      const px = toX(st.distM);
      ctx.fillStyle = hoverInfo?.holeId === st.hole.holeId ? '#facc15' : '#e2e8f0';
      ctx.fillText(st.hole.holeId, px, padT - 18);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '9.5px "IBM Plex Mono", monospace';
      ctx.fillText(`${Math.round(st.hole.collarElevM * lenFactor)}${lenUnit}`, px, padT - 6);
      ctx.font = '600 10px "IBM Plex Mono", monospace';
    }

    // Footer title / scale info
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `Cross-Section A–A′ (${stations.length} holes · ${Math.round(totalDistM * lenFactor).toLocaleString()} ${lenUnit} · VE ${exaggeration}×)`,
      padL,
      height - 10
    );

    ctx.restore();
  }, [stations, dataset.strataOrder, exaggeration, showWaste, lenFactor, lenUnit, hoverInfo]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || stations.length < 2) return;
    const rect = canvas.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * 880;
    const { padL, plotW, totalDistM } = layoutRef.current;

    let nearest = stations[0];
    let bestPx = Infinity;
    for (const st of stations) {
      const px = padL + (st.distM / totalDistM) * plotW;
      const d = Math.abs(px - sx);
      if (d < bestPx) {
        bestPx = d;
        nearest = st;
      }
    }
    if (bestPx <= 38) {
      setHoverInfo({
        holeId: nearest.hole.holeId,
        distM: nearest.distM,
        collarElevM: nearest.hole.collarElevM,
        intervals: nearest.intervals.filter((iv) => iv.isKeyStrata),
      });
    } else {
      setHoverInfo(null);
    }
  };

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${dataset.name.replace(/\s+/g, '_')}_cross_section.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  };

  const toggleCustomHole = (holeId: string) => {
    setOrderMode('custom');
    setCustomHoleIds((prev) =>
      prev.includes(holeId) ? prev.filter((id) => id !== holeId) : [...prev, holeId]
    );
  };

  return (
    <div className="space-y-3">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5">
            <span className="text-slate-500 dark:text-slate-400">Section Axis</span>
            <select
              value={orderMode}
              onChange={(e) => setOrderMode(e.target.value as OrderMode)}
              className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs"
            >
              <option value="west-east">West → East Transect</option>
              <option value="south-north">South → North Transect</option>
              <option value="nw-se">NW → SE Diagonal</option>
              <option value="custom">Custom Hole Sequence</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5">
            <span className="text-slate-500 dark:text-slate-400">Vertical Exag.</span>
            <select
              value={exaggeration}
              onChange={(e) => setExaggeration(Number(e.target.value))}
              className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-mono"
            >
              <option value={1}>1× (True Scale)</option>
              <option value={2}>2×</option>
              <option value={5}>5×</option>
              <option value={10}>10×</option>
              <option value={15}>15×</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showWaste}
              onChange={(e) => setShowWaste(e.target.checked)}
              className="accent-emerald-600"
            />
            <span>Shade Overburden</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          {onAddSectionLineToMap && orderedHoles.length >= 2 && (
            <button
              type="button"
              onClick={() => onAddSectionLineToMap(orderedHoles)}
              className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
            >
              <MapPin className="w-3.5 h-3.5 text-emerald-500" />
              <span>Add Section Line to Map</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleExportPng}
            className="px-2.5 py-1 text-xs rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export PNG</span>
          </button>
        </div>
      </div>

      {orderMode === 'custom' && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-slate-500 dark:text-slate-400 mr-1">Click holes in order:</span>
          {dataset.holes.map((h) => {
            const idx = customHoleIds.indexOf(h.holeId);
            const active = idx >= 0;
            return (
              <button
                key={h.holeId}
                type="button"
                onClick={() => toggleCustomHole(h.holeId)}
                className={`px-2 py-0.5 rounded border font-mono transition-colors ${
                  active
                    ? 'bg-amber-500/20 border-amber-500 text-amber-800 dark:text-amber-200 font-semibold'
                    : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {active ? `${idx + 1}. ` : ''}
                {h.holeId}
              </button>
            );
          })}
        </div>
      )}

      {/* Cross-Section Canvas */}
      <div className="rounded border border-slate-300 dark:border-slate-700 overflow-hidden bg-[#0f172a]">
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverInfo(null)}
          className="w-full h-auto block cursor-crosshair"
          style={{ aspectRatio: '880 / 400' }}
        />
      </div>

      {/* Seam Legend & Hover Probe */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-3">
          {dataset.strataOrder
            .filter((s) => s.isKeyStrata)
            .map((s) => (
              <span key={s.name} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block w-3 h-3 rounded-xs border border-black/20"
                  style={{ backgroundColor: s.color }}
                />
                <span className="font-medium text-slate-700 dark:text-slate-200">{s.name}</span>
              </span>
            ))}
        </div>

        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
          {hoverInfo ? (
            <span>
              <strong className="text-amber-600 dark:text-amber-400">{hoverInfo.holeId}</strong> ·
              Dist {Math.round(hoverInfo.distM * lenFactor).toLocaleString()} {lenUnit} · Collar{' '}
              {(hoverInfo.collarElevM * lenFactor).toFixed(1)} {lenUnit}
            </span>
          ) : (
            <span>Hover over any drillhole stick to inspect seam intersections & qualities</span>
          )}
        </div>
      </div>

      {hoverInfo && hoverInfo.intervals.length > 0 && (
        <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-2.5 text-[11px] font-mono tabular-nums overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <th className="py-1 pr-3">Seam</th>
                <th className="py-1 pr-3">Top ({lenUnit})</th>
                <th className="py-1 pr-3">Bottom ({lenUnit})</th>
                <th className="py-1 pr-3">Thickness ({lenUnit})</th>
                {dataset.qualityFields.map((qf) => (
                  <th key={qf} className="py-1 pr-3">
                    {qf}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hoverInfo.intervals.map((iv) => (
                <tr key={iv.id} className="border-b border-slate-200/60 dark:border-slate-800/60 last:border-0">
                  <td className="py-1 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                    {iv.strataName}
                  </td>
                  <td className="py-1 pr-3">{(iv.topElevM * lenFactor).toFixed(1)}</td>
                  <td className="py-1 pr-3">{(iv.bottomElevM * lenFactor).toFixed(1)}</td>
                  <td className="py-1 pr-3 font-semibold text-emerald-600 dark:text-emerald-400">
                    {(iv.thicknessM * lenFactor).toFixed(2)}
                  </td>
                  {dataset.qualityFields.map((qf) => (
                    <td key={qf} className="py-1 pr-3">
                      {Number.isFinite(iv.attributes[qf]) ? iv.attributes[qf] : '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
