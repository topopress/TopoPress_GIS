/**
 * TopoPress GIS — AutoCAD DXF (AC1009 / R12 ASCII) Vector & Contour Exporter
 *
 * Exports one or multiple vector layers (Points, LineStrings, Polygons, and Contours)
 * into a standards-compliant AutoCAD DXF file compatible with AutoCAD, Civil 3D,
 * Global Mapper, QGIS, MicroStation, Carlson, and LibreCAD.
 *
 * Features:
 * - Projects coordinates into the selected CRS (WGS84, Web Mercator, UTM 17N/18N, VA State Plane ftUS, Albers)
 * - Preserves 3D Z elevations on contours, 3D lines, polygons, and elevation-attributed points
 * - Automatically splits contour layers into <Layer>_INDEX and <Layer>_INTERMEDIATE CAD layers
 * - Maps TopoPress layer colors to nearest AutoCAD Color Index (ACI)
 * - Optional rotated elevation / feature TEXT labels on <Layer>_LABELS CAD layers
 */
import type { GeoFeature, GISLayer, LonLat, UnitsSystem } from './types';
import { getCRSUnits, projectLonLatToCRS } from './crs';
import { extractFeatureElevationM } from './terrainTexture';

const FT_PER_M = 3.280839895;

export interface DXFExportOptions {
  /** Target horizontal coordinate reference system (e.g. 'EPSG:26917', 'EPSG:2284', 'EPSG:4326') */
  crs: string;
  /** Project display units ('imperial' | 'metric') */
  units: UnitsSystem;
  /** Write 3D POLYLINE / VERTEX Z elevations (default true) */
  include3DElevation?: boolean;
  /** Write TEXT entities for contour elevations & feature names (default true) */
  includeLabels?: boolean;
}

export interface DXFExportResult {
  dxfText: string;
  blob: Blob;
  layerCount: number;
  featureCount: number;
  entityCount: number;
  cadLayerNames: string[];
  crs: string;
  zUnit: 'ft' | 'm';
}

interface CadLayerDef {
  name: string;
  aci: number;
}

/** Curated AutoCAD Color Index (ACI) RGB lookup for clean color matching */
const ACI_PALETTE: Array<{ aci: number; rgb: [number, number, number] }> = [
  { aci: 1, rgb: [255, 0, 0] }, // Red
  { aci: 2, rgb: [255, 255, 0] }, // Yellow
  { aci: 3, rgb: [0, 255, 0] }, // Green
  { aci: 4, rgb: [0, 255, 255] }, // Cyan
  { aci: 5, rgb: [0, 0, 255] }, // Blue
  { aci: 6, rgb: [255, 0, 255] }, // Magenta
  { aci: 7, rgb: [255, 255, 255] }, // White / Black (adaptive)
  { aci: 8, rgb: [128, 128, 128] }, // Dark Gray
  { aci: 9, rgb: [192, 192, 192] }, // Light Gray
  { aci: 10, rgb: [239, 68, 68] }, // Coral Red
  { aci: 20, rgb: [249, 115, 22] }, // Vivid Orange
  { aci: 30, rgb: [245, 158, 11] }, // Amber / Index Contour
  { aci: 32, rgb: [194, 120, 73] }, // Topo Brown / Intermediate Contour
  { aci: 34, rgb: [146, 64, 14] }, // Dark Saddle Brown
  { aci: 40, rgb: [234, 179, 8] }, // Gold
  { aci: 50, rgb: [132, 204, 22] }, // Lime
  { aci: 82, rgb: [16, 185, 129] }, // Emerald
  { aci: 94, rgb: [22, 163, 74] }, // Forest Green
  { aci: 130, rgb: [6, 182, 212] }, // Teal / Cyan
  { aci: 140, rgb: [14, 165, 233] }, // Sky Blue
  { aci: 150, rgb: [59, 130, 246] }, // Royal Blue
  { aci: 170, rgb: [99, 102, 241] }, // Indigo
  { aci: 200, rgb: [168, 85, 247] }, // Purple
  { aci: 220, rgb: [236, 72, 153] }, // Pink / Rose
];

function hexToAci(hex?: string): number {
  if (!hex || typeof hex !== 'string') return 7;
  const clean = hex.trim().replace(/^#/, '');
  let r = 255;
  let g = 255;
  let b = 255;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length === 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  } else {
    return 7;
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return 7;

  let bestAci = 7;
  let bestDist = Infinity;
  for (const entry of ACI_PALETTE) {
    const dr = r - entry.rgb[0];
    const dg = g - entry.rgb[1];
    const db = b - entry.rgb[2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      bestAci = entry.aci;
    }
  }
  return bestAci;
}

/** Sanitize a string into a valid AutoCAD DXF layer name */
function sanitizeCadLayerName(raw: string, fallback = 'LAYER'): string {
  const cleaned = raw
    .replace(/[<>\\/"':;?*|=,\s]+/g, '_')
    .replace(/[^A-Za-z0-9_$-]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

/** Sanitize DXF text string (ASCII safe, single line) */
function sanitizeDxfText(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 120);
}

function fmtNum(n: number, decimals = 6): string {
  if (!Number.isFinite(n)) return '0.0';
  const fixed = n.toFixed(decimals);
  // Strip trailing zeros while keeping at least one decimal digit for CAD parsers
  const trimmed = fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '.0');
  return trimmed === '-0.0' ? '0.0' : trimmed;
}

function isContourFeature(f: GeoFeature): boolean {
  const ct = f.properties?.contour_type;
  return ct === 'Index' || ct === 'Intermediate';
}

function getFeatureLabelText(f: GeoFeature, layer: GISLayer): string | null {
  const props = f.properties ?? {};
  const preferredField = layer.symbology?.labelField;
  if (preferredField && props[preferredField] !== undefined && props[preferredField] !== null) {
    const t = sanitizeDxfText(String(props[preferredField]));
    if (t) return t;
  }
  const candidates = ['label', 'name', 'station', 'parcel_id', 'title', 'id'];
  for (const key of candidates) {
    const v = props[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      const t = sanitizeDxfText(String(v));
      if (t) return t;
    }
  }
  return null;
}

/**
 * Serialize one or more vector GISLayers (Points, Lines, Polygons, Contours) into an AutoCAD DXF string + Blob.
 */
export function exportLayersToDXF(
  layers: GISLayer[],
  options: DXFExportOptions
): DXFExportResult {
  const vectorLayers = layers.filter(
    (l) => l.kind === 'vector' && Array.isArray(l.features) && l.features.length > 0
  );
  if (vectorLayers.length === 0) {
    throw new Error('No vector features available to export to DXF.');
  }

  const include3DElevation = options.include3DElevation ?? true;
  const includeLabels = options.includeLabels ?? true;
  const crs = options.crs || 'EPSG:4326';
  const crsUnits = getCRSUnits(crs);
  const coordDecimals = crsUnits === 'degrees' ? 7 : 3;
  const zUnit: 'ft' | 'm' = crsUnits === 'feet' || options.units === 'imperial' ? 'ft' : 'm';
  const zFactor = zUnit === 'ft' ? FT_PER_M : 1;
  // AutoCAD $INSUNITS: 0 = Unitless/Degrees, 2 = Feet, 6 = Meters
  const insUnits = crsUnits === 'feet' ? 2 : crsUnits === 'meters' ? 6 : 0;

  // Track unique CAD layers & colors
  const cadLayerMap = new Map<string, CadLayerDef>();
  const ensureCadLayer = (name: string, aci: number): string => {
    if (!cadLayerMap.has(name)) {
      cadLayerMap.set(name, { name, aci });
    }
    return name;
  };

  // Pre-project all geometry so we can compute exact $EXTMIN / $EXTMAX and auto-scale TEXT heights
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const trackPoint = (x: number, y: number, z: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  interface ProjectedPointEntity {
    kind: 'POINT';
    cadLayer: string;
    x: number;
    y: number;
    z: number;
  }
  interface ProjectedPolylineEntity {
    kind: 'POLYLINE';
    cadLayer: string;
    closed: boolean;
    elevationZ: number;
    vertices: Array<[number, number, number]>;
  }
  interface ProjectedTextEntity {
    kind: 'TEXT';
    cadLayer: string;
    x: number;
    y: number;
    z: number;
    text: string;
    angleDeg: number;
  }

  const entities: Array<ProjectedPointEntity | ProjectedPolylineEntity> = [];
  const pendingLabels: ProjectedTextEntity[] = [];
  const usedBaseNames = new Set<string>();
  let totalFeatures = 0;

  const resolveZ = (feature: GeoFeature, rawCoord?: LonLat | number[]): number => {
    if (!include3DElevation) return 0;
    const elevM = extractFeatureElevationM(feature, rawCoord);
    if (elevM === null || !Number.isFinite(elevM)) return 0;
    return elevM * zFactor;
  };

  for (let li = 0; li < vectorLayers.length; li++) {
    const layer = vectorLayers[li];
    const feats = layer.features ?? [];
    if (feats.length === 0) continue;

    let baseName = sanitizeCadLayerName(layer.name, `LAYER_${li + 1}`);
    if (usedBaseNames.has(baseName)) {
      let suffix = 2;
      while (usedBaseNames.has(`${baseName}_${suffix}`)) suffix++;
      baseName = `${baseName}_${suffix}`;
    }
    usedBaseNames.add(baseName);

    const hasContours = feats.some(isContourFeature);
    const hasIndexContours = hasContours && feats.some((f) => f.properties?.contour_type === 'Index');

    const minorHex = layer.symbology?.strokeColor ?? '#10b981';
    const indexRule = layer.symbology?.rules?.find(
      (r) => String(r.value ?? '').toLowerCase() === 'index'
    );
    const indexHex = indexRule?.strokeColor ?? '#f59e0b';

    const defaultAci = hexToAci(minorHex);
    const indexAci = hexToAci(indexHex);
    const labelLayerName = `${baseName}_LABELS`;

    for (const f of feats) {
      totalFeatures++;
      const isContour = isContourFeature(f);
      const isIndex = f.properties?.contour_type === 'Index';
      const cadLayer = isContour
        ? ensureCadLayer(
            isIndex ? `${baseName}_INDEX` : `${baseName}_INTERMEDIATE`,
            isIndex ? indexAci : defaultAci
          )
        : ensureCadLayer(baseName, defaultAci);

      if (f.geometry.type === 'Point') {
        const raw = f.geometry.coordinates as LonLat;
        const [x, y] = projectLonLatToCRS(raw, crs);
        const z = resolveZ(f, raw);
        trackPoint(x, y, z);
        entities.push({ kind: 'POINT', cadLayer, x, y, z });

        if (includeLabels) {
          const text = getFeatureLabelText(f, layer);
          if (text) {
            ensureCadLayer(labelLayerName, 7);
            pendingLabels.push({
              kind: 'TEXT',
              cadLayer: labelLayerName,
              x,
              y,
              z,
              text,
              angleDeg: 0,
            });
          }
        }
      } else if (f.geometry.type === 'LineString') {
        const coords = f.geometry.coordinates as LonLat[];
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const vertices: Array<[number, number, number]> = [];
        for (const c of coords) {
          const [x, y] = projectLonLatToCRS(c, crs);
          const z = resolveZ(f, c);
          trackPoint(x, y, z);
          vertices.push([x, y, z]);
        }
        const elevZ = vertices[0]?.[2] ?? 0;
        entities.push({
          kind: 'POLYLINE',
          cadLayer,
          closed: false,
          elevationZ: elevZ,
          vertices,
        });

        // Place contour elevation labels on Index contours (or all contours if no Index exists)
        if (includeLabels && (!isContour || isIndex || !hasIndexContours)) {
          const text = getFeatureLabelText(f, layer);
          if (text && vertices.length >= 2) {
            const midIdx = Math.floor(vertices.length / 2);
            const p0 = vertices[Math.max(0, midIdx - 1)];
            const p1 = vertices[Math.min(vertices.length - 1, midIdx)];
            const mx = (p0[0] + p1[0]) / 2;
            const my = (p0[1] + p1[1]) / 2;
            const mz = (p0[2] + p1[2]) / 2;
            let angleDeg = (Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) * 180) / Math.PI;
            // Keep CAD text upright so it never reads upside down
            if (angleDeg > 90) angleDeg -= 180;
            if (angleDeg <= -90) angleDeg += 180;
            ensureCadLayer(labelLayerName, isContour ? indexAci : 7);
            pendingLabels.push({
              kind: 'TEXT',
              cadLayer: labelLayerName,
              x: mx,
              y: my,
              z: mz,
              text,
              angleDeg,
            });
          }
        }
      } else if (f.geometry.type === 'Polygon') {
        const rings = f.geometry.coordinates as LonLat[][];
        if (!Array.isArray(rings) || rings.length === 0) continue;

        let centroidX = 0;
        let centroidY = 0;
        let centroidZ = 0;
        let outerCount = 0;

        rings.forEach((ring, ringIdx) => {
          if (!Array.isArray(ring) || ring.length < 3) return;
          // Drop duplicate closing vertex because DXF closed polyline flag (1) closes automatically
          const first = ring[0];
          const last = ring[ring.length - 1];
          const isClosedDup =
            ring.length > 3 &&
            Math.abs(first[0] - last[0]) < 1e-11 &&
            Math.abs(first[1] - last[1]) < 1e-11;
          const openRing = isClosedDup ? ring.slice(0, -1) : ring;
          if (openRing.length < 3) return;

          const vertices: Array<[number, number, number]> = [];
          for (const c of openRing) {
            const [x, y] = projectLonLatToCRS(c, crs);
            const z = resolveZ(f, c);
            trackPoint(x, y, z);
            vertices.push([x, y, z]);
            if (ringIdx === 0) {
              centroidX += x;
              centroidY += y;
              centroidZ += z;
              outerCount++;
            }
          }
          const elevZ = vertices[0]?.[2] ?? 0;
          entities.push({
            kind: 'POLYLINE',
            cadLayer,
            closed: true,
            elevationZ: elevZ,
            vertices,
          });
        });

        if (includeLabels && outerCount > 0) {
          const text = getFeatureLabelText(f, layer);
          if (text) {
            ensureCadLayer(labelLayerName, 7);
            pendingLabels.push({
              kind: 'TEXT',
              cadLayer: labelLayerName,
              x: centroidX / outerCount,
              y: centroidY / outerCount,
              z: centroidZ / outerCount,
              text,
              angleDeg: 0,
            });
          }
        }
      }
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    minZ = 0;
    maxX = 0;
    maxY = 0;
    maxZ = 0;
  }

  const spanX = Math.max(0, maxX - minX);
  const spanY = Math.max(0, maxY - minY);
  const diag = Math.hypot(spanX, spanY);
  // Scale text height proportionally to drawing extent (sensible in degrees, meters, or feet)
  const textHeight =
    diag > 0
      ? Math.max(crsUnits === 'degrees' ? 0.00004 : 0.5, diag * 0.0075)
      : crsUnits === 'degrees'
        ? 0.0001
        : 5;

  const lines: string[] = [];
  const pushPair = (code: number, value: string | number) => {
    lines.push(String(code), String(value));
  };

  // 1. HEADER SECTION
  pushPair(0, 'SECTION');
  pushPair(2, 'HEADER');
  pushPair(9, '$ACADVER');
  pushPair(1, 'AC1009');
  pushPair(9, '$INSUNITS');
  pushPair(70, insUnits);
  pushPair(9, '$EXTMIN');
  pushPair(10, fmtNum(minX, coordDecimals));
  pushPair(20, fmtNum(minY, coordDecimals));
  pushPair(30, fmtNum(minZ, 3));
  pushPair(9, '$EXTMAX');
  pushPair(10, fmtNum(maxX, coordDecimals));
  pushPair(20, fmtNum(maxY, coordDecimals));
  pushPair(30, fmtNum(maxZ, 3));
  pushPair(0, 'ENDSEC');

  // 2. TABLES SECTION (LTYPE + LAYER)
  pushPair(0, 'SECTION');
  pushPair(2, 'TABLES');

  // LTYPE table
  pushPair(0, 'TABLE');
  pushPair(2, 'LTYPE');
  pushPair(70, 1);
  pushPair(0, 'LTYPE');
  pushPair(2, 'CONTINUOUS');
  pushPair(70, 0);
  pushPair(3, 'Solid line');
  pushPair(72, 65);
  pushPair(73, 0);
  pushPair(40, '0.0');
  pushPair(0, 'ENDTAB');

  // LAYER table
  const cadLayers = Array.from(cadLayerMap.values());
  pushPair(0, 'TABLE');
  pushPair(2, 'LAYER');
  pushPair(70, cadLayers.length + 1);

  // Default layer 0
  pushPair(0, 'LAYER');
  pushPair(2, '0');
  pushPair(70, 0);
  pushPair(62, 7);
  pushPair(6, 'CONTINUOUS');

  for (const cl of cadLayers) {
    pushPair(0, 'LAYER');
    pushPair(2, cl.name);
    pushPair(70, 0);
    pushPair(62, cl.aci);
    pushPair(6, 'CONTINUOUS');
  }
  pushPair(0, 'ENDTAB');
  pushPair(0, 'ENDSEC');

  // 3. ENTITIES SECTION
  pushPair(0, 'SECTION');
  pushPair(2, 'ENTITIES');

  let entityCount = 0;

  for (const ent of entities) {
    if (ent.kind === 'POINT') {
      pushPair(0, 'POINT');
      pushPair(8, ent.cadLayer);
      pushPair(10, fmtNum(ent.x, coordDecimals));
      pushPair(20, fmtNum(ent.y, coordDecimals));
      pushPair(30, fmtNum(ent.z, 3));
      entityCount++;
    } else if (ent.kind === 'POLYLINE') {
      const polyFlags = (ent.closed ? 1 : 0) | (include3DElevation ? 8 : 0);
      const vertexFlags = include3DElevation ? 32 : 0;

      pushPair(0, 'POLYLINE');
      pushPair(8, ent.cadLayer);
      pushPair(66, 1); // vertices follow
      pushPair(10, '0.0');
      pushPair(20, '0.0');
      pushPair(30, fmtNum(ent.elevationZ, 3));
      pushPair(70, polyFlags);

      for (const [vx, vy, vz] of ent.vertices) {
        pushPair(0, 'VERTEX');
        pushPair(8, ent.cadLayer);
        pushPair(10, fmtNum(vx, coordDecimals));
        pushPair(20, fmtNum(vy, coordDecimals));
        pushPair(30, fmtNum(vz, 3));
        if (vertexFlags !== 0) {
          pushPair(70, vertexFlags);
        }
      }

      pushPair(0, 'SEQEND');
      pushPair(8, ent.cadLayer);
      entityCount++;
    }
  }

  for (const lbl of pendingLabels) {
    pushPair(0, 'TEXT');
    pushPair(8, lbl.cadLayer);
    pushPair(10, fmtNum(lbl.x, coordDecimals));
    pushPair(20, fmtNum(lbl.y, coordDecimals));
    pushPair(30, fmtNum(lbl.z, 3));
    pushPair(40, fmtNum(textHeight, coordDecimals));
    pushPair(1, lbl.text);
    if (Math.abs(lbl.angleDeg) > 0.05) {
      pushPair(50, fmtNum(lbl.angleDeg, 2));
    }
    entityCount++;
  }

  pushPair(0, 'ENDSEC');
  pushPair(0, 'EOF');

  const dxfText = `${lines.join('\r\n')}\r\n`;
  const blob = new Blob([dxfText], { type: 'application/dxf' });

  return {
    dxfText,
    blob,
    layerCount: vectorLayers.length,
    featureCount: totalFeatures,
    entityCount,
    cadLayerNames: cadLayers.map((c) => c.name),
    crs,
    zUnit,
  };
}
