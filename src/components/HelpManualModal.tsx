import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  Image as ImageIcon,
  Maximize2,
  Search,
  X,
} from 'lucide-react';
import {
  buildManualMarkdown,
  HELP_MANUAL_CHAPTERS,
  MANUAL_CHANGELOG,
  MANUAL_LAST_UPDATED,
  type ManualIllustration,
  type ManualSvgDiagramId,
} from '../gis/helpManualData';

interface HelpManualModalProps {
  initialChapterId?: string;
  onClose: () => void;
}

/** Crisp technical SVG schematics illustrating exact DEM Compare, Mining, and Offset geometry */
const ManualSvgDiagram: React.FC<{ id: ManualSvgDiagramId; title: string }> = ({ id, title }) => {
  if (id === 'bilinear-cell') {
    return (
      <svg
        viewBox="0 0 640 250"
        role="img"
        aria-label={title}
        className="w-full h-auto max-h-[260px] select-none"
      >
        <rect x="0" y="0" width="640" height="250" rx="6" className="fill-slate-950" />
        {/* Subtle background grid */}
        <g stroke="#1e293b" strokeWidth="1">
          <line x1="60" y1="30" x2="60" y2="215" />
          <line x1="170" y1="30" x2="170" y2="215" />
          <line x1="280" y1="30" x2="280" y2="215" />
          <line x1="60" y1="55" x2="310" y2="55" />
          <line x1="60" y1="130" x2="310" y2="130" />
          <line x1="60" y1="205" x2="310" y2="205" />
        </g>
        {/* Active 2x2 cell-center square */}
        <rect
          x="115"
          y="85"
          width="110"
          height="90"
          fill="rgba(16, 185, 129, 0.12)"
          stroke="#10b981"
          strokeWidth="1.8"
          strokeDasharray="5 3"
        />
        {/* Interpolation helper lines */}
        <line x1="185" y1="85" x2="185" y2="175" stroke="#38bdf8" strokeWidth="1.3" strokeDasharray="3 3" />
        <line x1="115" y1="120" x2="225" y2="120" stroke="#38bdf8" strokeWidth="1.3" strokeDasharray="3 3" />

        {/* Corner cell centers */}
        <circle cx="115" cy="85" r="5" fill="#f8fafc" stroke="#10b981" strokeWidth="2" />
        <circle cx="225" cy="85" r="5" fill="#f8fafc" stroke="#10b981" strokeWidth="2" />
        <circle cx="115" cy="175" r="5" fill="#f8fafc" stroke="#10b981" strokeWidth="2" />
        <circle cx="225" cy="175" r="5" fill="#f8fafc" stroke="#10b981" strokeWidth="2" />

        {/* Sampled output cell center */}
        <circle cx="185" cy="120" r="6" fill="#f59e0b" stroke="#0f172a" strokeWidth="2" />

        {/* Corner labels */}
        <g fontFamily="IBM Plex Mono, monospace" fontSize="11" fill="#e2e8f0">
          <text x="88" y="74">z00 (c0, r0)</text>
          <text x="206" y="74">z10 (c1, r0)</text>
          <text x="88" y="196">z01 (c0, r1)</text>
          <text x="206" y="196">z11 (c1, r1)</text>
          <text x="195" y="114" fill="#fbbf24" fontWeight="600">(cx, cy)</text>
          <text x="142" y="78" fill="#38bdf8">tx</text>
          <text x="234" y="106" fill="#38bdf8">ty</text>
        </g>

        {/* Right-side explanatory callout schematic */}
        <g fontFamily="IBM Plex Mono, monospace" fontSize="11">
          <text x="348" y="54" fill="#94a3b8" fontWeight="600">PIXEL-CENTER ALIGNMENT</text>
          <text x="348" y="80" fill="#e2e8f0">1. fc = u · cols − 0.5</text>
          <text x="348" y="100" fill="#e2e8f0">   fr = v · rows − 0.5</text>
          <text x="348" y="128" fill="#38bdf8">2. top = z00 + (z10 − z00)·tx</text>
          <text x="348" y="148" fill="#38bdf8">   bot = z01 + (z11 − z01)·tx</text>
          <text x="348" y="176" fill="#fbbf24" fontWeight="600">3. z* = top + (bot − top)·ty</text>
          <text x="348" y="206" fill="#94a3b8" fontSize="10">
            Edge NoData: re-normalizes valid corners
          </text>
          <text x="348" y="222" fill="#94a3b8" fontSize="10">
            when Σw_valid ≥ 0.25; else returns NaN
          </text>
        </g>
      </svg>
    );
  }

  if (id === 'cutfill-prism') {
    return (
      <svg
        viewBox="0 0 640 245"
        role="img"
        aria-label={title}
        className="w-full h-auto max-h-[260px] select-none"
      >
        <rect x="0" y="0" width="640" height="245" rx="6" className="fill-slate-950" />
        {/* Baseline */}
        <line x1="40" y1="205" x2="600" y2="205" stroke="#334155" strokeWidth="1" />

        {/* Cut prisms (Surface A below Surface B => Red) */}
        <rect x="75" y="110" width="44" height="58" fill="rgba(239, 68, 68, 0.28)" stroke="#ef4444" strokeWidth="1.2" />
        <rect x="119" y="102" width="44" height="72" fill="rgba(239, 68, 68, 0.34)" stroke="#ef4444" strokeWidth="1.2" />
        <rect x="163" y="96" width="44" height="78" fill="rgba(239, 68, 68, 0.38)" stroke="#ef4444" strokeWidth="1.2" />
        <rect x="207" y="104" width="44" height="56" fill="rgba(239, 68, 68, 0.28)" stroke="#ef4444" strokeWidth="1.2" />
        <rect x="251" y="116" width="44" height="26" fill="rgba(239, 68, 68, 0.22)" stroke="#ef4444" strokeWidth="1.2" />

        {/* Fill prisms (Surface A above Surface B => Blue) */}
        <rect x="339" y="96" width="44" height="32" fill="rgba(56, 189, 248, 0.26)" stroke="#38bdf8" strokeWidth="1.2" />
        <rect x="383" y="84" width="44" height="52" fill="rgba(56, 189, 248, 0.34)" stroke="#38bdf8" strokeWidth="1.2" />
        <rect x="427" y="88" width="44" height="56" fill="rgba(56, 189, 248, 0.34)" stroke="#38bdf8" strokeWidth="1.2" />
        <rect x="471" y="104" width="44" height="44" fill="rgba(56, 189, 248, 0.28)" stroke="#38bdf8" strokeWidth="1.2" />
        <rect x="515" y="122" width="44" height="24" fill="rgba(56, 189, 248, 0.22)" stroke="#38bdf8" strokeWidth="1.2" />

        {/* Surface B (Original Ground - dashed amber) */}
        <path
          d="M 55 114 Q 165 88 275 120 T 575 148"
          fill="none"
          stroke="#fbbf24"
          strokeWidth="2.2"
          strokeDasharray="6 4"
        />

        {/* Surface A (As-Built / Design - solid emerald) */}
        <path
          d="M 55 162 Q 165 186 295 138 T 430 84 T 575 124"
          fill="none"
          stroke="#10b981"
          strokeWidth="2.5"
        />

        {/* Zero-change crossing */}
        <circle cx="316" cy="130" r="4.5" fill="#ffffff" stroke="#0f172a" strokeWidth="1.5" />

        {/* Dimension labels */}
        <g fontFamily="IBM Plex Mono, monospace" fontSize="10.5">
          <text x="112" y="72" fill="#f87171" fontWeight="600">CUT ZONE (Δz &lt; 0)</text>
          <text x="112" y="86" fill="#fca5a5" fontSize="9.5">V_cut += |Δz_i| · Δx · Δy</text>

          <text x="378" y="54" fill="#38bdf8" fontWeight="600">FILL ZONE (Δz &gt; 0)</text>
          <text x="378" y="68" fill="#bae6fd" fontSize="9.5">V_fill += (+Δz_i) · Δx · Δy</text>

          <text x="278" y="156" fill="#e2e8f0" fontSize="9.5">Δz = 0</text>
          <text x="172" y="224" fill="#94a3b8" fontSize="10">Cell Width Δx</text>
          <line x1="163" y1="211" x2="207" y2="211" stroke="#94a3b8" strokeWidth="1.3" />

          {/* Legend */}
          <line x1="42" y1="26" x2="66" y2="26" stroke="#10b981" strokeWidth="2.5" />
          <text x="72" y="30" fill="#e2e8f0">Grid A (Compare / New)</text>
          <line x1="252" y1="26" x2="276" y2="26" stroke="#fbbf24" strokeWidth="2.2" strokeDasharray="5 3" />
          <text x="282" y="30" fill="#e2e8f0">Grid B (Reference / Base)</text>
        </g>
      </svg>
    );
  }

  if (id === 'strata-column') {
    return (
      <svg
        viewBox="0 0 640 265"
        role="img"
        aria-label={title}
        className="w-full h-auto max-h-[275px] select-none"
      >
        <rect x="0" y="0" width="640" height="265" rx="6" className="fill-slate-950" />
        {/* Ground topography */}
        <path d="M 40 62 Q 210 30 390 54 T 600 44" fill="none" stroke="#10b981" strokeWidth="2.5" />
        <path
          d="M 40 62 Q 210 30 390 54 T 600 44 L 600 105 L 40 120 Z"
          fill="rgba(148, 163, 184, 0.1)"
        />

        {/* Upper Seam (Seam 1) with pinch-out on right */}
        <path
          d="M 40 120 Q 220 106 390 112 L 520 106 L 390 128 Q 220 128 40 144 Z"
          fill="#334155"
          stroke="#f59e0b"
          strokeWidth="1.6"
        />

        {/* Interburden region */}
        <path
          d="M 40 144 Q 220 128 390 128 L 520 106 L 600 105 L 600 172 L 40 188 Z"
          fill="rgba(100, 116, 139, 0.14)"
        />

        {/* Lower Seam (Seam 2) continuous */}
        <path
          d="M 40 188 Q 260 172 600 172 L 600 198 Q 260 202 40 218 Z"
          fill="#1e293b"
          stroke="#38bdf8"
          strokeWidth="1.6"
        />

        {/* Drillholes DH-1, DH-2, DH-3 */}
        {[120, 320, 545].map((x, idx) => (
          <g key={x}>
            <line x1={x} y1={idx === 0 ? 48 : idx === 1 ? 47 : 47} x2={x} y2="235" stroke="#e2e8f0" strokeWidth="1.8" />
            <circle cx={x} cy={idx === 0 ? 48 : idx === 1 ? 47 : 47} r="4" fill="#f59e0b" stroke="#0f172a" strokeWidth="1.4" />
            <text
              x={x}
              y="32"
              textAnchor="middle"
              fontFamily="IBM Plex Mono, monospace"
              fontSize="10.5"
              fill="#f8fafc"
              fontWeight="600"
            >
              DH-0{idx + 1}
            </text>
          </g>
        ))}

        {/* Pinch-out marker */}
        <circle cx="520" cy="106" r="4.5" fill="#ef4444" stroke="#ffffff" strokeWidth="1.3" />

        {/* Engineering annotations */}
        <g fontFamily="IBM Plex Mono, monospace" fontSize="10">
          <text x="135" y="84" fill="#cbd5e1">Overburden = Surface − Top₁</text>
          <text x="135" y="133" fill="#fbbf24" fontWeight="600">Seam 1 (T₁ = Top₁ − Bot₁)</text>
          <text x="135" y="162" fill="#94a3b8">Interburden = Bot₁ − Top₂</text>
          <text x="135" y="198" fill="#38bdf8" fontWeight="600">Seam 2 (Non-Crossing: Top₂ ≤ Bot₁)</text>
          <text x="455" y="92" fill="#fca5a5" fontWeight="600">Pinch-Out (T₁ = 0)</text>
          <text x="545" y="250" textAnchor="middle" fill="#94a3b8" fontSize="9.5">
            Missed Seam 1 ⇒ 0 m sample
          </text>
        </g>
      </svg>
    );
  }

  if (id === 'pit-frustum') {
    return (
      <svg
        viewBox="0 0 640 265"
        role="img"
        aria-label={title}
        className="w-full h-auto max-h-[275px] select-none"
      >
        <rect x="0" y="0" width="640" height="265" rx="6" className="fill-slate-950" />

        {/* Original surface line */}
        <line x1="36" y1="68" x2="604" y2="68" stroke="#64748b" strokeWidth="1.2" strokeDasharray="5 4" />

        {/* Left stepped highwall (3 benches) */}
        <polyline
          points="36,68 90,68 110,112 135,112 155,156 180,156 200,200 350,200 370,156 395,156 415,112 435,68"
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="2.2"
        />

        {/* Excavated frustum shaded */}
        <polygon
          points="90,68 200,200 350,200 435,68"
          fill="rgba(56, 189, 248, 0.12)"
          stroke="#38bdf8"
          strokeWidth="1.3"
          strokeDasharray="4 3"
        />

        {/* Seam at pit floor */}
        <rect x="200" y="200" width="150" height="16" fill="#334155" stroke="#10b981" strokeWidth="1.8" />

        {/* Spoil pile on right */}
        <polygon
          points="450,68 495,24 555,24 600,68"
          fill="rgba(245, 158, 11, 0.22)"
          stroke="#f59e0b"
          strokeWidth="1.8"
        />

        {/* Depth & setback arrows */}
        <line x1="72" y1="68" x2="72" y2="200" stroke="#fbbf24" strokeWidth="1.5" />
        <line x1="90" y1="228" x2="200" y2="228" stroke="#38bdf8" strokeWidth="1.5" />

        <g fontFamily="IBM Plex Mono, monospace" fontSize="10">
          <text x="52" y="138" fill="#fbbf24" fontWeight="600">H</text>
          <text x="118" y="244" fill="#38bdf8" fontWeight="600">Setback S</text>
          <text x="136" y="106" fill="#cbd5e1" fontSize="9.5">W_berm</text>
          <text x="96" y="96" fill="#cbd5e1" fontSize="9.5">θ_face</text>
          <text x="235" y="90" fill="#bae6fd" fontWeight="600">A_top (Pit Crest)</text>
          <text x="228" y="192" fill="#6ee7b7" fontWeight="600">A_bot (Pit Floor)</text>
          <text x="224" y="212" fill="#f8fafc" fontSize="9.5">Target Seam (t_seam)</text>
          <text x="470" y="54" fill="#fcd34d" fontWeight="600">Spoil (V_loose)</text>
          <text x="462" y="84" fill="#94a3b8" fontSize="9.5">Repose Angle α</text>
        </g>
      </svg>
    );
  }

  if (id === 'pillar-plan') {
    return (
      <svg
        viewBox="0 0 640 255"
        role="img"
        aria-label={title}
        className="w-full h-auto max-h-[265px] select-none"
      >
        <rect x="0" y="0" width="640" height="255" rx="6" className="fill-slate-950" />

        {/* Tributary area highlight around center pillar */}
        <rect
          x="130"
          y="40"
          width="170"
          height="140"
          fill="rgba(56, 189, 248, 0.14)"
          stroke="#38bdf8"
          strokeWidth="1.6"
          strokeDasharray="6 3"
        />

        {/* 2x2 grid of solid pillars */}
        <rect x="40" y="64" width="62" height="92" fill="#334155" stroke="#64748b" strokeWidth="1.4" />
        <rect x="158" y="64" width="114" height="92" fill="#1e293b" stroke="#f59e0b" strokeWidth="2.2" />
        <rect x="328" y="64" width="62" height="92" fill="#334155" stroke="#64748b" strokeWidth="1.4" />

        {/* Dimension lines */}
        <line x1="130" y1="28" x2="300" y2="28" stroke="#38bdf8" strokeWidth="1.4" />
        <line x1="102" y1="110" x2="158" y2="110" stroke="#10b981" strokeWidth="1.6" />
        <line x1="158" y1="170" x2="272" y2="170" stroke="#fbbf24" strokeWidth="1.4" />
        <line x1="286" y1="64" x2="286" y2="156" stroke="#fbbf24" strokeWidth="1.4" />

        <g fontFamily="IBM Plex Mono, monospace" fontSize="10.5">
          <text x="172" y="22" fill="#38bdf8" fontWeight="600">Center Spacing Cx</text>
          <text x="115" y="104" fill="#6ee7b7" fontWeight="600">We</text>
          <text x="184" y="114" fill="#f8fafc" fontWeight="600">SOLID PILLAR</text>
          <text x="188" y="130" fill="#fbbf24" fontSize="9.5">Wp × Lp</text>
          <text x="202" y="185" fill="#fbbf24">Lp = Cx − We</text>
          <text x="292" y="114" fill="#fbbf24">Wp</text>
          <text x="140" y="210" fill="#94a3b8" fontSize="10">
            Dashed box = Tributary Roof Area (Cx × Cy)
          </text>

          {/* Right side formula summary */}
          <text x="415" y="64" fill="#94a3b8" fontWeight="600">TRIBUTARY LOAD MODEL</text>
          <text x="415" y="92" fill="#e2e8f0">e = 1 − (Wp·Lp)/(Cx·Cy)</text>
          <text x="415" y="118" fill="#38bdf8">σ_p = (1.10 · Depth) / (1 − e)</text>
          <text x="415" y="146" fill="#fbbf24">Sp = S1·(0.64 + 0.54·Wp/H</text>
          <text x="415" y="164" fill="#fbbf24">      − 0.18·Wp²/(H·Lp))</text>
          <text x="415" y="196" fill="#10b981" fontWeight="600">SF = Sp / σ_p  (≥ 1.50 Stable)</text>
        </g>
      </svg>
    );
  }

  // 'polygon-offset'
  return (
    <svg
      viewBox="0 0 640 245"
      role="img"
      aria-label={title}
      className="w-full h-auto max-h-[255px] select-none"
    >
      <rect x="0" y="0" width="640" height="245" rx="6" className="fill-slate-950" />
      {/* Outside offset polygon */}
      <polygon
        points="100,45 315,45 365,135 280,205 110,190"
        fill="rgba(16, 185, 129, 0.12)"
        stroke="#10b981"
        strokeWidth="2"
      />
      {/* Original polygon */}
      <polygon
        points="135,78 292,78 326,134 266,174 140,162"
        fill="rgba(56, 189, 248, 0.16)"
        stroke="#38bdf8"
        strokeWidth="2"
      />
      {/* Inside offset polygon */}
      <polygon
        points="164,104 270,104 290,132 252,148 166,140"
        fill="rgba(245, 158, 11, 0.14)"
        stroke="#f59e0b"
        strokeWidth="1.6"
        strokeDasharray="4 3"
      />
      {/* Normal arrow on top edge */}
      <line x1="215" y1="78" x2="215" y2="45" stroke="#10b981" strokeWidth="1.8" />
      <polygon points="215,42 211,50 219,50" fill="#10b981" />
      {/* Vertex markers */}
      <circle cx="292" cy="78" r="4" fill="#38bdf8" />
      <circle cx="315" cy="45" r="4.5" fill="#10b981" />

      <g fontFamily="IBM Plex Mono, monospace" fontSize="10.5">
        <text x="224" y="64" fill="#6ee7b7" fontWeight="600">+d · n_i</text>
        <text x="322" y="44" fill="#6ee7b7">P&apos;_i (exact miter)</text>
        <text x="395" y="66" fill="#10b981" fontWeight="600">Outside Buffer (+d)</text>
        <text x="395" y="84" fill="#94a3b8" fontSize="9.5">Expands every edge by exact distance d</text>

        <text x="395" y="116" fill="#38bdf8" fontWeight="600">Source Polygon</text>
        <text x="395" y="134" fill="#94a3b8" fontSize="9.5">Projected to local meter plane</text>

        <text x="395" y="166" fill="#fbbf24" fontWeight="600">Inside Buffer (−d)</text>
        <text x="395" y="184" fill="#94a3b8" fontSize="9.5">Insets every edge by exact distance d</text>
      </g>
    </svg>
  );
};

/** Resilient figure block with click-to-zoom lightbox and styled SVG fallback */
const ManualFigure: React.FC<{
  illustration: ManualIllustration;
  onZoom: (ill: ManualIllustration) => void;
}> = ({ illustration, onZoom }) => {
  const [failed, setFailed] = useState(false);

  return (
    <figure className="my-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0e141d] overflow-hidden">
      <div className="relative group">
        {!failed ? (
          <img
            src={illustration.src}
            alt={illustration.alt}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            onClick={() => onZoom(illustration)}
            className="w-full h-auto max-h-[380px] object-cover cursor-zoom-in block bg-slate-950"
          />
        ) : (
          <div className="w-full h-56 flex flex-col items-center justify-center gap-2 bg-slate-900 text-slate-400 px-6 text-center">
            <ImageIcon className="w-8 h-8 text-slate-500" />
            <div className="text-xs font-medium text-slate-300">{illustration.figureNumber}</div>
            <div className="text-xs text-slate-400 max-w-md">{illustration.alt}</div>
          </div>
        )}
        {!failed && (
          <button
            type="button"
            onClick={() => onZoom(illustration)}
            className="absolute top-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium bg-slate-950/80 text-slate-100 border border-slate-700/80 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity whitespace-nowrap"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Expand</span>
          </button>
        )}
      </div>
      <figcaption className="px-4 py-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300 border-t border-slate-200 dark:border-slate-800">
        <span className="font-semibold text-slate-900 dark:text-slate-100">{illustration.figureNumber}.</span>{' '}
        {illustration.caption}
      </figcaption>
    </figure>
  );
};

export const HelpManualModal: React.FC<HelpManualModalProps> = ({
  initialChapterId,
  onClose,
}) => {
  const [activeChapterId, setActiveChapterId] = useState<string>(
    initialChapterId && HELP_MANUAL_CHAPTERS.some((c) => c.id === initialChapterId)
      ? initialChapterId
      : HELP_MANUAL_CHAPTERS[0].id
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [zoomedFigure, setZoomedFigure] = useState<ManualIllustration | null>(null);
  const contentScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (zoomedFigure) setZoomedFigure(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, zoomedFigure]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredChapters = useMemo(() => {
    if (!normalizedQuery) return HELP_MANUAL_CHAPTERS;
    return HELP_MANUAL_CHAPTERS.filter((ch) => {
      if (
        ch.title.toLowerCase().includes(normalizedQuery) ||
        ch.subtitle.toLowerCase().includes(normalizedQuery) ||
        ch.category.toLowerCase().includes(normalizedQuery)
      ) {
        return true;
      }
      return ch.sections.some((sec) => {
        if (
          sec.heading.toLowerCase().includes(normalizedQuery) ||
          sec.summary.toLowerCase().includes(normalizedQuery) ||
          (sec.tip && sec.tip.toLowerCase().includes(normalizedQuery))
        ) {
          return true;
        }
        if (sec.steps?.some((s) => s.toLowerCase().includes(normalizedQuery))) return true;
        if (
          sec.bulletPoints?.some(
            (b) =>
              b.term.toLowerCase().includes(normalizedQuery) ||
              b.detail.toLowerCase().includes(normalizedQuery)
          )
        ) {
          return true;
        }
        if (
          sec.formulas?.some(
            (f) =>
              f.title.toLowerCase().includes(normalizedQuery) ||
              f.equation.toLowerCase().includes(normalizedQuery) ||
              f.description.toLowerCase().includes(normalizedQuery)
          )
        ) {
          return true;
        }
        if (
          sec.table?.rows.some((r) =>
            r.some((cell) => cell.toLowerCase().includes(normalizedQuery))
          )
        ) {
          return true;
        }
        return false;
      });
    });
  }, [normalizedQuery]);

  const activeChapter =
    HELP_MANUAL_CHAPTERS.find((c) => c.id === activeChapterId) ?? HELP_MANUAL_CHAPTERS[0];

  const activeIdx = HELP_MANUAL_CHAPTERS.findIndex((c) => c.id === activeChapter.id);
  const prevChapter = activeIdx > 0 ? HELP_MANUAL_CHAPTERS[activeIdx - 1] : null;
  const nextChapter =
    activeIdx < HELP_MANUAL_CHAPTERS.length - 1 ? HELP_MANUAL_CHAPTERS[activeIdx + 1] : null;

  const selectChapter = (id: string) => {
    setActiveChapterId(id);
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const scrollToSection = (sectionId: string) => {
    const el = document.getElementById(`manual-sec-${sectionId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleDownloadMarkdown = () => {
    const md = buildManualMarkdown();
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'TopoPress_GIS_User_Manual.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const categories: Array<'Core GIS' | 'Vector & Raster' | 'Calculations & Modeling' | 'Output & Reference'> = [
    'Core GIS',
    'Vector & Raster',
    'Calculations & Modeling',
    'Output & Reference',
  ];

  return (
    <div className="fixed inset-0 z-[110] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 md:p-5">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="TopoPress GIS User Manual and Calculations Guide"
        className="w-full max-w-[1280px] h-[90vh] flex flex-col rounded-lg bg-white dark:bg-[#111722] border border-slate-300 dark:border-slate-800 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
      >
        {/* Top Header Bar: Breadcrumb + Actions */}
        <div className="h-12 px-4 flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0d121b] shrink-0">
          <div className="flex items-center gap-2 min-w-0 text-xs">
            <BookOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
              TopoPress GIS User Manual
            </span>
            <span className="text-slate-400 dark:text-slate-600" aria-hidden="true">/</span>
            <span className="text-slate-600 dark:text-slate-300 truncate">
              {activeChapter.number}. {activeChapter.title}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Markdown</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close User Manual"
              className="inline-flex items-center justify-center w-8 h-8 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main Workspace Split: Left TOC Sidebar + Right Reading Pane */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* Left Navigation Sidebar */}
          <aside className="w-full md:w-[272px] shrink-0 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0e131d] flex flex-col min-h-0 max-h-[210px] md:max-h-none">
            <div className="p-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search tools, math, shortcuts..."
                  aria-label="Search manual topics"
                  className="w-full pl-8 pr-7 py-1.5 text-xs rounded bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            <nav className="flex-1 overflow-y-auto p-3 space-y-4">
              {filteredChapters.length === 0 ? (
                <div className="py-6 px-2 text-center text-xs text-slate-500 dark:text-slate-400">
                  No chapters match "{searchQuery}".
                </div>
              ) : (
                categories.map((cat) => {
                  const group = filteredChapters.filter((c) => c.category === cat);
                  if (group.length === 0) return null;
                  return (
                    <div key={cat}>
                      <div className="px-2 mb-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        {cat}
                      </div>
                      <div className="space-y-0.5">
                        {group.map((ch) => {
                          const isActive = ch.id === activeChapter.id;
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => selectChapter(ch.id)}
                              className={`w-full flex items-baseline gap-2 px-2.5 py-2 rounded text-left text-xs transition-colors ${
                                isActive
                                  ? 'bg-emerald-600 text-white font-medium'
                                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/80'
                              }`}
                            >
                              <span
                                className={`font-mono tabular-nums text-[11px] shrink-0 ${
                                  isActive ? 'text-emerald-100' : 'text-slate-400 dark:text-slate-500'
                                }`}
                              >
                                {ch.number}.
                              </span>
                              <span className="truncate">{ch.shortTitle}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </nav>

            <div className="hidden md:block px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
              Living Manual · Updated {MANUAL_LAST_UPDATED}
            </div>
          </aside>

          {/* Right Scrollable Chapter Content */}
          <main ref={contentScrollRef} className="flex-1 overflow-y-auto px-5 md:px-10 py-7">
            <div className="max-w-4xl mx-auto">
              {/* Chapter Header */}
              <header className="pb-6 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-2">
                  <span>{activeChapter.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Chapter {activeChapter.number} of {HELP_MANUAL_CHAPTERS.length}</span>
                </div>
                <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50 [text-wrap:balance]">
                  {activeChapter.number}. {activeChapter.title}
                </h1>
                <p className="mt-2.5 text-sm md:text-[15px] leading-relaxed text-slate-600 dark:text-slate-300 max-w-3xl">
                  {activeChapter.subtitle}
                </p>

                {/* In-chapter section quick-jump links */}
                {activeChapter.sections.length > 1 && (
                  <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                    <span className="text-slate-400 dark:text-slate-500 font-medium">On this page:</span>
                    {activeChapter.sections.map((sec) => (
                      <button
                        key={sec.id}
                        type="button"
                        onClick={() => scrollToSection(sec.id)}
                        className="text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap"
                      >
                        {sec.heading}
                      </button>
                    ))}
                  </div>
                )}
              </header>

              {/* Chapter Sections */}
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {activeChapter.sections.map((sec) => (
                  <section key={sec.id} id={`manual-sec-${sec.id}`} className="py-7">
                    <h2 className="text-lg md:text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                      {sec.heading}
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                      {sec.summary}
                    </p>

                    {sec.paragraphs?.map((p, idx) => (
                      <p key={idx} className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                        {p}
                      </p>
                    ))}

                    {/* Generated Example Illustration */}
                    {sec.illustration && (
                      <ManualFigure
                        illustration={sec.illustration}
                        onZoom={(ill) => setZoomedFigure(ill)}
                      />
                    )}

                    {/* Workflow Steps */}
                    {sec.steps && sec.steps.length > 0 && (
                      <ol className="mt-4 space-y-2.5 text-sm text-slate-700 dark:text-slate-200">
                        {sec.steps.map((step, idx) => (
                          <li key={idx} className="flex items-baseline gap-3 leading-relaxed">
                            <span className="font-mono tabular-nums text-xs font-semibold text-emerald-700 dark:text-emerald-400 shrink-0 w-5">
                              {idx + 1}.
                            </span>
                            <span>{step}</span>
                          </li>
                        ))}
                      </ol>
                    )}

                    {/* Structured Key/Value Feature List */}
                    {sec.bulletPoints && sec.bulletPoints.length > 0 && (
                      <dl className="mt-4 space-y-3">
                        {sec.bulletPoints.map((bp, idx) => (
                          <div
                            key={idx}
                            className="pb-3 border-b last:border-b-0 border-slate-100 dark:border-slate-800/70"
                          >
                            <dt className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {bp.term}
                            </dt>
                            <dd className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                              {bp.detail}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {/* Custom Annotated SVG Math Schematic */}
                    {sec.svgDiagram && (
                      <figure className="my-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 overflow-hidden">
                        <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-200">{sec.svgDiagram.title}</span>
                          <span className="text-slate-400 font-mono">Schematic</span>
                        </div>
                        <div className="p-3">
                          <ManualSvgDiagram id={sec.svgDiagram.id} title={sec.svgDiagram.title} />
                        </div>
                        <figcaption className="px-4 py-2.5 text-xs leading-relaxed text-slate-300 border-t border-slate-800 bg-[#0d131d]">
                          {sec.svgDiagram.caption}
                        </figcaption>
                      </figure>
                    )}

                    {/* Background Mathematical Formulas & Worked Examples */}
                    {sec.formulas && sec.formulas.length > 0 && (
                      <div className="mt-5 space-y-5">
                        {sec.formulas.map((f, fIdx) => (
                          <div
                            key={fIdx}
                            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0d131d] p-4 md:p-5"
                          >
                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {f.title}
                            </div>

                            {/* Primary + secondary monospace formulas */}
                            <div className="mt-3 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-3.5 py-3 font-mono text-xs md:text-[12.5px] leading-relaxed text-emerald-800 dark:text-emerald-300 overflow-x-auto tabular-nums">
                              <div className="font-semibold">{f.equation}</div>
                              {f.secondaryEquations?.map((eq, eIdx) => (
                                <div
                                  key={eIdx}
                                  className="mt-1.5 text-slate-700 dark:text-slate-300 font-normal"
                                >
                                  {eq}
                                </div>
                              ))}
                            </div>

                            <p className="mt-3 text-xs md:text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
                              {f.description}
                            </p>

                            {/* Variable Definitions Table */}
                            <div className="mt-3 overflow-x-auto">
                              <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                    <th className="py-1.5 pr-4 font-medium w-32">Variable</th>
                                    <th className="py-1.5 pr-4 font-medium">Definition</th>
                                    <th className="py-1.5 font-medium text-right w-24">Units</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                                  {f.variables.map((v, vIdx) => (
                                    <tr key={vIdx}>
                                      <td className="py-1.5 pr-4 font-mono font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                        {v.symbol}
                                      </td>
                                      <td className="py-1.5 pr-4 text-slate-600 dark:text-slate-300">
                                        {v.meaning}
                                      </td>
                                      <td className="py-1.5 font-mono text-right text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                        {v.units ?? '—'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>

                            {/* Worked Numerical Example */}
                            {f.workedExample && (
                              <div className="mt-4 pt-3.5 border-t border-slate-200 dark:border-slate-800">
                                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                  {f.workedExample.title}
                                </div>
                                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                                  {f.workedExample.inputs}
                                </p>
                                <div className="mt-2 space-y-1 font-mono text-[11.5px] tabular-nums text-slate-700 dark:text-slate-200">
                                  {f.workedExample.steps.map((st, sIdx) => (
                                    <div key={sIdx}>{st}</div>
                                  ))}
                                </div>
                                <div className="mt-2 text-xs font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                                  Result: {f.workedExample.result}
                                </div>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Reference Table */}
                    {sec.table && (
                      <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50 dark:bg-[#0d131d] border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                              {sec.table.headers.map((h, hIdx) => (
                                <th key={hIdx} className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                            {sec.table.rows.map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                              >
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className={`px-3.5 py-2.5 leading-relaxed ${
                                      cIdx === 0
                                        ? 'font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap'
                                        : 'text-slate-600 dark:text-slate-300'
                                    }`}
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Practical Tip */}
                    {sec.tip && (
                      <div className="mt-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0e1520] px-4 py-3 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">Tip:</span>{' '}
                        {sec.tip}
                      </div>
                    )}
                  </section>
                ))}

                {/* Living Manual Revision Log shown at end of Chapter 10 */}
                {activeChapter.id === 'shortcuts-reference' && (
                  <section className="py-7">
                    <h2 className="text-lg md:text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                      Manual Revision History
                    </h2>
                    <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                      This manual is maintained alongside the software and updated whenever new GIS, terrain, or mining features are introduced.
                    </p>
                    <div className="mt-4 space-y-3">
                      {MANUAL_CHANGELOG.map((item, idx) => (
                        <div
                          key={idx}
                          className="pb-3 border-b last:border-b-0 border-slate-200 dark:border-slate-800"
                        >
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {item.date}
                          </div>
                          <p className="mt-1 text-xs md:text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
                            {item.summary}
                          </p>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>

              {/* Bottom Chapter Navigation */}
              <footer className="mt-4 pt-6 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
                {prevChapter ? (
                  <button
                    type="button"
                    onClick={() => selectChapter(prevChapter.id)}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4 shrink-0" />
                    <span className="truncate">
                      {prevChapter.number}. {prevChapter.shortTitle}
                    </span>
                  </button>
                ) : (
                  <div />
                )}

                {nextChapter ? (
                  <button
                    type="button"
                    onClick={() => selectChapter(nextChapter.id)}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500 transition-colors"
                  >
                    <span className="truncate">
                      {nextChapter.number}. {nextChapter.shortTitle}
                    </span>
                    <ChevronRight className="w-4 h-4 shrink-0" />
                  </button>
                ) : (
                  <div />
                )}
              </footer>
            </div>
          </main>
        </div>
      </div>

      {/* Full-Resolution Figure Lightbox */}
      {zoomedFigure && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zoomedFigure.figureNumber}
          onClick={() => setZoomedFigure(null)}
          className="fixed inset-0 z-[120] bg-slate-950/90 flex flex-col items-center justify-center p-6 cursor-zoom-out"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-5xl w-full rounded-lg overflow-hidden border border-slate-700 bg-[#0d121b] shadow-2xl cursor-default"
          >
            <div className="px-4 py-2.5 flex items-center justify-between border-b border-slate-800">
              <span className="text-xs font-semibold text-slate-100">
                {zoomedFigure.figureNumber}
              </span>
              <button
                type="button"
                onClick={() => setZoomedFigure(null)}
                aria-label="Close zoomed figure"
                className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={zoomedFigure.src}
              alt={zoomedFigure.alt}
              referrerPolicy="no-referrer"
              className="w-full h-auto max-h-[75vh] object-contain bg-slate-950"
            />
            <div className="px-4 py-3 text-xs text-slate-300 border-t border-slate-800">
              {zoomedFigure.caption}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
