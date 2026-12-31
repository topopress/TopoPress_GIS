/**
 * Geospatial Format Import / Export Registry & Parsers
 * Supports:
 * - Vector: GeoJSON, Shapefile (.shp/.dbf/.shx), GeoPackage (.gpkg), KML/KMZ, GPX, CSV/WKT
 * - Raster/Grid: GeoTIFF, COG, JPG/PNG + World Files (.jgw/.pgw), ASCII Grid DEM (.asc), MBTiles
 * - Web Project Manifest (.topopress.json + ZIP bundle)
 */
import JSZip from 'jszip';
import type {
  BBox,
  CropPolygonMask,
  GeoFeature,
  GeometryType,
  GISLayer,
  LonLat,
  UnitsSystem,
  WebProjectManifest,
} from './types';
import { sampleElevationGrid } from './elevation';
import { pointInCropMask } from './polygonCrop';
import { elevationAttributeForUnits } from './geoprocessing';

export interface FormatRegistryItem {
  id: string;
  label: string;
  extensions: string[];
  kind: 'vector' | 'raster' | 'package';
  canImport: boolean;
  canExport: boolean;
  adapter: string;
  description: string;
}

export const SUPPORTED_FORMATS: FormatRegistryItem[] = [
  { id: 'geojson', label: 'GeoJSON', extensions: ['.geojson', '.json'], kind: 'vector', canImport: true, canExport: true, adapter: 'TopoPress Vector Kernel', description: 'RFC 7946 standard vector features & attributes' },
  { id: 'shapefile', label: 'ESRI Shapefile', extensions: ['.shp', '.zip'], kind: 'vector', canImport: true, canExport: true, adapter: 'GDAL / OGR Bridge', description: 'Classic .shp/.dbf/.shx/.prj vector archive' },
  { id: 'geopackage', label: 'OGC GeoPackage', extensions: ['.gpkg'], kind: 'vector', canImport: true, canExport: true, adapter: 'GDAL / OGR Bridge', description: 'SQLite-based open geospatial container' },
  { id: 'kml', label: 'KML / KMZ', extensions: ['.kml', '.kmz'], kind: 'vector', canImport: true, canExport: true, adapter: 'TopoPress Vector Kernel + JSZip', description: 'Google Earth & mobile GPS vector archive' },
  { id: 'gpx', label: 'GPX GPS Track', extensions: ['.gpx'], kind: 'vector', canImport: true, canExport: true, adapter: 'TopoPress Vector Kernel', description: 'Waypoints, tracks, and routes from handheld GPS' },
  { id: 'csv-wkt', label: 'CSV / WKT Table', extensions: ['.csv', '.tsv'], kind: 'vector', canImport: true, canExport: true, adapter: 'TopoPress Vector Kernel', description: 'Tabular lat/lon or Well-Known Text geometry' },
  { id: 'dxf', label: 'AutoCAD DXF', extensions: ['.dxf'], kind: 'vector', canImport: false, canExport: true, adapter: 'TopoPress CAD DXF Writer', description: '3D CAD vectors & contours for AutoCAD, Civil 3D & Global Mapper' },
  { id: 'geotiff', label: 'GeoTIFF / COG', extensions: ['.tif', '.tiff'], kind: 'raster', canImport: true, canExport: true, adapter: 'GDAL / OGR Bridge', description: 'Georeferenced raster & Cloud-Optimized GeoTIFF' },
  { id: 'worldfile', label: 'JPG / PNG + World File', extensions: ['.jpg', '.png', '.jgw', '.pgw'], kind: 'raster', canImport: true, canExport: true, adapter: 'Canvas Rasterizer + JGW Writer', description: 'High-res image paired with 6-line affine world file' },
  { id: 'ascii-dem', label: 'ESRI ASCII Grid DEM', extensions: ['.asc', '.dem'], kind: 'raster', canImport: true, canExport: true, adapter: '3DEP Elevation Kernel', description: 'Plain-text elevation grid for CAD/hydrology' },
  { id: 'mbtiles', label: 'MBTiles Tile Archive', extensions: ['.mbtiles'], kind: 'package', canImport: true, canExport: true, adapter: 'MBTiles Packer', description: 'Offline raster/vector tile pyramid package' },
];

export function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Serialize a GISLayer to GeoJSON FeatureCollection */
export function layerToGeoJSON(layer: GISLayer): {
  type: 'FeatureCollection';
  name: string;
  crs: { type: 'name'; properties: { name: string } };
  features: Array<{
    type: 'Feature';
    id: string;
    geometry: GeoFeature['geometry'];
    properties: GeoFeature['properties'];
  }>;
} {
  return {
    type: 'FeatureCollection',
    name: layer.name,
    crs: { type: 'name', properties: { name: layer.crs } },
    features: (layer.features ?? []).map((f) => ({
      type: 'Feature',
      id: f.id,
      geometry: f.geometry,
      properties: f.properties,
    })),
  };
}

/** Serialize multiple vector layers into a valid KML 2.2 document */
export function layersToKML(layers: GISLayer[], projectName: string): string {
  const esc = (s: unknown) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const folders = layers
    .filter((l) => l.kind === 'vector' && l.features && l.features.length > 0)
    .map((layer) => {
      const placemarks = (layer.features ?? [])
        .map((f) => {
          const title = esc(f.properties.name ?? f.properties.parcel_id ?? f.properties.label ?? f.id);
          const desc = Object.entries(f.properties)
            .map(([k, v]) => `${esc(k)}: ${esc(v)}`)
            .join('\n');
          let geomXml = '';
          if (f.geometry.type === 'Point') {
            const [lon, lat] = f.geometry.coordinates as LonLat;
            geomXml = `<Point><coordinates>${lon.toFixed(6)},${lat.toFixed(6)},0</coordinates></Point>`;
          } else if (f.geometry.type === 'LineString') {
            const coords = (f.geometry.coordinates as LonLat[])
              .map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`)
              .join(' ');
            geomXml = `<LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString>`;
          } else if (f.geometry.type === 'Polygon') {
            const ring = (f.geometry.coordinates as LonLat[][])[0];
            const coords = ring.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
            geomXml = `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
          }
          const extEntries = Object.entries(f.properties)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => `<Data name="${esc(k)}"><value>${esc(String(v))}</value></Data>`)
            .join('');
          const extXml = extEntries ? `<ExtendedData>${extEntries}</ExtendedData>` : '';
          return `    <Placemark><name>${title}</name><description>${desc}</description>${extXml}${geomXml}</Placemark>`;
        })
        .join('\n');
      return `  <Folder><name>${esc(layer.name)}</name>\n${placemarks}\n  </Folder>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${esc(projectName)}</name>
${folders}
</Document>
</kml>`;
}

/** Package KML into a genuine binary KMZ archive via JSZip */
export async function exportKMZBlob(layers: GISLayer[], projectName: string): Promise<Blob> {
  const zip = new JSZip();
  zip.file('doc.kml', layersToKML(layers, projectName));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

/** Generate a 6-line ESRI World File (.jgw / .pgw) from image pixel size and geographic bbox */
export function generateWorldFileText(widthPx: number, heightPx: number, bbox: BBox): string {
  const pixelWidth = (bbox.maxLon - bbox.minLon) / Math.max(1, widthPx);
  const pixelHeight = -(bbox.maxLat - bbox.minLat) / Math.max(1, heightPx);
  const topLeftLon = bbox.minLon + pixelWidth / 2;
  const topLeftLat = bbox.maxLat + pixelHeight / 2;
  return [
    pixelWidth.toFixed(10),
    '0.0000000000',
    '0.0000000000',
    pixelHeight.toFixed(10),
    topLeftLon.toFixed(8),
    topLeftLat.toFixed(8),
  ].join('\n');
}

/** Generate an ESRI ASCII Grid (.asc) DEM from the 3DEP terrain engine, with optional polygon crop mask */
export async function exportASCIIGridText(
  bbox: BBox,
  cols = 80,
  rows = 60,
  offlineMode = false,
  cropPolygon?: CropPolygonMask | null
): Promise<string> {
  const safeCols = Math.max(2, Math.min(512, Math.round(cols)));
  const safeRows = Math.max(2, Math.min(512, Math.round(rows)));
  const grid = await sampleElevationGrid(bbox, safeCols, safeRows, !offlineMode);
  const dx = (bbox.maxLon - bbox.minLon) / safeCols;
  const dy = (bbox.maxLat - bbox.minLat) / safeRows;
  const isSquare = Math.abs(dx - dy) / Math.max(dx, dy, 1e-12) < 0.02;
  const cellHeader = isSquare
    ? [`cellsize      ${((dx + dy) / 2).toFixed(8)}`]
    : [`dx            ${dx.toFixed(8)}`, `dy            ${dy.toFixed(8)}`];
  const header = [
    `ncols         ${safeCols}`,
    `nrows         ${safeRows}`,
    `xllcorner     ${bbox.minLon.toFixed(6)}`,
    `yllcorner     ${bbox.minLat.toFixed(6)}`,
    ...cellHeader,
    `NODATA_value  -9999`,
  ].join('\n');
  const lines: string[] = [header];
  for (let r = 0; r < safeRows; r++) {
    const cellLat = bbox.maxLat - (r + 0.5) * dy;
    const rowVals: string[] = [];
    for (let c = 0; c < safeCols; c++) {
      if (cropPolygon) {
        const cellLon = bbox.minLon + (c + 0.5) * dx;
        if (!pointInCropMask(cellLon, cellLat, cropPolygon)) {
          rowVals.push('-9999');
          continue;
        }
      }
      const val = grid.values[r * safeCols + c];
      rowVals.push(Number.isFinite(val) ? val.toFixed(2) : '-9999');
    }
    lines.push(rowVals.join(' '));
  }
  return lines.join('\n');
}

/** Export MBTiles-compatible offline package (.zip containing metadata.json + tile manifest + GeoJSON) */
export async function exportMBTilesBundle(
  projectName: string,
  bbox: BBox,
  zoom: number,
  canvasDataUrl: string | null,
  layers: GISLayer[]
): Promise<Blob> {
  const zip = new JSZip();
  const metadata = {
    name: projectName,
    type: 'overlay',
    version: '1.3',
    description: 'Exported from TopoPress GIS MBTiles Packer',
    format: 'png',
    bounds: `${bbox.minLon.toFixed(6)},${bbox.minLat.toFixed(6)},${bbox.maxLon.toFixed(6)},${bbox.maxLat.toFixed(6)}`,
    minzoom: Math.max(8, Math.floor(zoom) - 2),
    maxzoom: Math.min(18, Math.ceil(zoom) + 2),
    scheme: 'xyz',
    generator: 'TopoPress GIS',
  };
  zip.file('metadata.json', JSON.stringify(metadata, null, 2));
  if (canvasDataUrl) {
    const base64 = canvasDataUrl.split(',')[1];
    if (base64) {
      zip.file(`tiles/${Math.round(zoom)}/preview.png`, base64, { base64: true });
    }
  }
  layers
    .filter((l) => l.kind === 'vector')
    .forEach((l) => {
      zip.file(`vectors/${l.id}.geojson`, JSON.stringify(layerToGeoJSON(l), null, 2));
    });
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

/** Export CSV with WKT geometry column */
export function layerToCSVWKT(layer: GISLayer): string {
  const features = layer.features ?? [];
  const keys = Array.from(new Set(features.flatMap((f) => Object.keys(f.properties))));
  const header = ['id', ...keys, 'wkt'].join(',');
  const toWkt = (f: GeoFeature): string => {
    if (f.geometry.type === 'Point') {
      const [lon, lat] = f.geometry.coordinates as LonLat;
      return `POINT (${lon.toFixed(6)} ${lat.toFixed(6)})`;
    }
    if (f.geometry.type === 'LineString') {
      const pts = (f.geometry.coordinates as LonLat[]).map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`).join(', ');
      return `LINESTRING (${pts})`;
    }
    const ring = (f.geometry.coordinates as LonLat[][])[0]
      .map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`)
      .join(', ');
    return `POLYGON ((${ring}))`;
  };
  const rows = features.map((f) => {
    const vals = [f.id, ...keys.map((k) => f.properties[k] ?? ''), toWkt(f)];
    return vals.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
  });
  return [header, ...rows].join('\n');
}

/** Build lightweight Web Project Manifest for the standalone GitHub Pages Dropbox Web Viewer */
export function buildWebProjectManifest(
  projectName: string,
  crs: string,
  center: LonLat,
  zoom: number,
  bounds: BBox,
  layers: GISLayer[]
): WebProjectManifest {
  const basemapLayer = layers.find((l) => l.kind === 'xyz' || l.kind === 'wms' || l.kind === 'wmts');
  return {
    schemaVersion: '1.0',
    app: 'TopoPress GIS',
    exportedAt: new Date().toISOString(),
    projectName,
    crs,
    center,
    zoom,
    bounds,
    basemap: {
      id: basemapLayer?.id ?? 'usgs-topo',
      name: basemapLayer?.name ?? 'USGS US Topo',
      url:
        basemapLayer?.sourceUrl ??
        'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
      attribution: basemapLayer?.attribution ?? 'USGS The National Map',
    },
    layers: layers
      .filter((l) => l.kind === 'vector')
      .map((l) => ({
        id: l.id,
        name: l.name,
        kind: l.kind,
        visible: l.visible,
        opacity: l.opacity,
        geometryType: l.geometryType,
        symbology: l.symbology,
        geojsonUrl: `./assets/${l.id}.geojson`,
        inlineGeoJSON: {
          type: 'FeatureCollection',
          features: (l.features ?? []).map((f) => ({
            type: 'Feature',
            id: f.id,
            geometry: f.geometry,
            properties: f.properties,
          })),
        },
      })),
  };
}

interface KmlSchemaField {
  name: string;
  displayName?: string;
  type?: string;
}

function findAllByLocalName(root: Document | Element, localName: string): Element[] {
  const target = localName.toLowerCase();
  const all = root.getElementsByTagName('*');
  const out: Element[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.localName.toLowerCase() === target) out.push(el);
  }
  return out;
}

function findDirectChildrenByLocalName(parent: Element, localName: string): Element[] {
  const target = localName.toLowerCase();
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName.toLowerCase() === target) out.push(child);
  }
  return out;
}

function findDirectChildText(parent: Element, localName: string): string | null {
  const child = findDirectChildrenByLocalName(parent, localName)[0];
  return child ? child.textContent ?? '' : null;
}

function stripSimpleHtml(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCellText(el: Element): string {
  return (el.textContent ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function coerceKmlValue(raw: string, declaredType?: string): string | number | boolean | null {
  const trimmed = raw.replace(/\u00a0/g, ' ').trim();
  if (trimmed === '') return '';
  if (/^<null>$/i.test(trimmed)) return null;

  const t = declaredType?.toLowerCase();
  if (t && ['int', 'uint', 'short', 'ushort', 'float', 'double'].includes(t)) {
    const normalized = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(trimmed)
      ? trimmed.replace(/,/g, '')
      : trimmed;
    const n = Number(normalized);
    if (Number.isFinite(n)) return n;
    return trimmed;
  }
  if (t === 'bool' || t === 'boolean') {
    if (trimmed.toLowerCase() === 'true' || trimmed === '1') return true;
    if (trimmed.toLowerCase() === 'false' || trimmed === '0') return false;
    return trimmed;
  }
  if (t === 'string') return trimmed;

  // Untyped: convert plain numbers without leading zeros (preserves ZIP/APN codes like "01234")
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) return n;
  }
  return trimmed;
}

function setAttrCaseInsensitive(
  target: Record<string, string | number | boolean | null>,
  rawKey: string,
  val: string | number | boolean | null,
  overwrite = false
): void {
  const key = rawKey.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!key) return;
  const lower = key.toLowerCase();
  const existingKey = Object.keys(target).find((k) => k.toLowerCase() === lower);
  if (existingKey !== undefined) {
    const cur = target[existingKey];
    if (overwrite || cur === '' || cur === null || cur === undefined) {
      target[existingKey] = val;
    }
    return;
  }
  target[key] = val;
}

function parseKmlXmlDocument(text: string): Document {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length === 0) {
    return doc;
  }

  // Repair common KML XML glitches (bare ampersands outside CDATA, undeclared gx/atom/xsi prefixes)
  const cdataBlocks: string[] = [];
  let sanitized = text.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (m) => {
    cdataBlocks.push(m);
    return `__KML_CDATA_${cdataBlocks.length - 1}__`;
  });
  sanitized = sanitized.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');
  sanitized = sanitized.replace(/<kml\b([^>]*)>/i, (full, attrs: string) => {
    let extra = '';
    if (/\bgx:/i.test(sanitized) && !/xmlns:gx\s*=/i.test(attrs)) {
      extra += ' xmlns:gx="http://www.google.com/kml/ext/2.2"';
    }
    if (/\batom:/i.test(sanitized) && !/xmlns:atom\s*=/i.test(attrs)) {
      extra += ' xmlns:atom="http://www.w3.org/2005/Atom"';
    }
    if (/\bxsi:/i.test(sanitized) && !/xmlns:xsi\s*=/i.test(attrs)) {
      extra += ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
    }
    return extra ? `<kml${attrs}${extra}>` : full;
  });
  sanitized = sanitized.replace(/__KML_CDATA_(\d+)__/g, (_, idx) => cdataBlocks[Number(idx)] ?? '');

  const retryDoc = parser.parseFromString(sanitized, 'application/xml');
  if (retryDoc.getElementsByTagName('parsererror').length === 0) {
    return retryDoc;
  }

  // Final resilient fallback: HTML parser — convert CDATA to escaped text so HTML doesn't turn CDATA into comments
  const htmlSafe = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner: string) =>
    inner.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  );
  return parser.parseFromString(htmlSafe, 'text/html');
}

function isGenericTableHeaderRow(k: string, v: string): boolean {
  const kl = k.toLowerCase().trim();
  const vl = v.toLowerCase().trim();
  return (
    (kl === 'field' || kl === 'attribute' || kl === 'name' || kl === 'key' || kl === 'property') &&
    (vl === 'value' || vl === 'values' || vl === 'data')
  );
}

function normalizeDescriptionHtmlSource(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Handle double-escaped HTML inside CDATA or XML (e.g. &lt;table&gt;&lt;tr&gt;...)
  if (!/<[a-z][\s\S]*>/i.test(trimmed) && /&lt;\s*\/?\s*(?:table|tr|td|th|div|p|br|b|strong|ul|li|dl|dt|span|html|body)\b/i.test(trimmed)) {
    const decoded = new DOMParser().parseFromString(trimmed, 'text/html').documentElement.textContent ?? trimmed;
    return decoded.trim();
  }
  return trimmed;
}

function extractInlineBoldPairs(root: Element): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  const bolds = Array.from(root.querySelectorAll('b, strong'));
  if (bolds.length === 0) return pairs;

  const BLOCK_TAGS = new Set([
    'BR', 'P', 'DIV', 'LI', 'TR', 'TD', 'TH', 'TABLE', 'HR', 'UL', 'OL', 'DL', 'DT', 'DD',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE',
  ]);

  for (const b of bolds) {
    // Skip bold elements nested inside another bold
    if (b.parentElement?.closest('b, strong')) continue;
    const rawKey = cleanCellText(b);
    if (!rawKey || rawKey.length > 80) continue;

    // If bold is the sole element child of an inline wrapper (<font>/<span>), walk from that wrapper
    let anchor: Node = b;
    if (
      b.parentElement &&
      (b.parentElement.tagName === 'FONT' || b.parentElement.tagName === 'SPAN') &&
      b.parentElement.children.length === 1 &&
      (b.parentElement.textContent ?? '').trim() === rawKey
    ) {
      anchor = b.parentElement;
    }

    const valChunks: string[] = [];
    let sib = anchor.nextSibling;
    let skippedLeadingBr = false;
    while (sib) {
      if (sib.nodeType === 1) {
        const el = sib as Element;
        const tag = el.tagName.toUpperCase();
        if (tag === 'BR' && !skippedLeadingBr && valChunks.join('').trim() === '') {
          skippedLeadingBr = true;
          sib = sib.nextSibling;
          continue;
        }
        if (BLOCK_TAGS.has(tag) || tag === 'B' || tag === 'STRONG' || el.querySelector('b, strong, br, table')) {
          break;
        }
        valChunks.push(el.textContent ?? '');
      } else if (sib.nodeType === 3) {
        valChunks.push(sib.textContent ?? '');
      }
      sib = sib.nextSibling;
    }

    const rawVal = valChunks.join(' ').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    const hadSep = /[:=]\s*$/.test(rawKey) || /^\s*[:=]/.test(rawVal);
    const key = rawKey.replace(/[:=]\s*$/, '').trim();
    const val = rawVal.replace(/^\s*[:=]\s*/, '').trim();

    if (!key || /^(?:https?|ftp|mailto)$/i.test(key)) continue;
    if (hadSep || val.length > 0) {
      pairs.push([key, val]);
    }
  }

  return pairs;
}

function extractKmlDescriptionAttributes(
  descText: string
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  const trimmed = normalizeDescriptionHtmlSource(descText);
  if (!trimmed) return out;

  const hasHtml = /<[a-z][\s\S]*>/i.test(trimmed);
  if (hasHtml) {
    const htmlDoc = new DOMParser().parseFromString(trimmed, 'text/html');
    // Remove style/script noise before reading text
    htmlDoc.querySelectorAll('style, script, head').forEach((el) => el.remove());

    // 0. Check QGIS / GDAL textattributes markup (.atr-name + .atr-value)
    const atrNames = Array.from(htmlDoc.querySelectorAll('.atr-name'));
    if (atrNames.length > 0) {
      for (const nameEl of atrNames) {
        const key = cleanCellText(nameEl).replace(/[:=]\s*$/, '').trim();
        const container = nameEl.closest('li, tr, div, p') ?? nameEl.parentElement;
        const valEl = container?.querySelector('.atr-value');
        const val = valEl ? cleanCellText(valEl) : '';
        if (key && key.length <= 100) {
          setAttrCaseInsensitive(out, key, coerceKmlValue(val));
        }
      }
      if (Object.keys(out).length > 0) return out;
    }

    // 1. Check leaf horizontal tables (1 header row + 1 data row of N columns)
    const handledTables = new Set<Element>();
    const tables = Array.from(htmlDoc.querySelectorAll('table'));
    for (const table of tables) {
      if (table.querySelector('table')) continue;
      const multiCellRows = Array.from(table.querySelectorAll('tr'))
        .map((r) => Array.from(r.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD'))
        .filter((cells) => cells.length >= 2);
      if (multiCellRows.length === 2) {
        const hdrCells = multiCellRows[0];
        const valCells = multiCellRows[1];
        const headerIsTh = hdrCells.every((c) => c.tagName === 'TH');
        if (hdrCells.length === valCells.length && (hdrCells.length > 2 || headerIsTh)) {
          handledTables.add(table);
          hdrCells.forEach((hc, i) => {
            const key = cleanCellText(hc).replace(/[:=]\s*$/, '').trim();
            const val = cleanCellText(valCells[i]);
            if (key && key.length <= 100 && !isGenericTableHeaderRow(key, val)) {
              setAttrCaseInsensitive(out, key, coerceKmlValue(val));
            }
          });
        }
      }
    }

    // 2. Check leaf key-value <tr> rows (ArcGIS / County GIS / Global Mapper / Google Earth tables)
    const allRows = Array.from(htmlDoc.querySelectorAll('tr'));
    for (const row of allRows) {
      if (row.querySelector('table')) continue;
      const parentTable = row.closest('table');
      if (parentTable && handledTables.has(parentTable)) continue;
      const cells = Array.from(row.children).filter(
        (c) => c.tagName === 'TH' || c.tagName === 'TD'
      );

      if (cells.length === 2) {
        const key = cleanCellText(cells[0]).replace(/[:=]\s*$/, '').trim();
        const val = cleanCellText(cells[1]);
        if (!key || key.length > 100 || isGenericTableHeaderRow(key, val)) continue;

        // If right cell itself holds multi-row HTML key/value pairs (<br>, <b>, etc.), unpack them
        if (cells[1].querySelector('br, b, strong, div, p, li')) {
          const innerPairs = extractKmlDescriptionAttributes(cells[1].innerHTML);
          const innerKeys = Object.keys(innerPairs).filter((k) => k !== 'description');
          if (innerKeys.length >= 2) {
            for (const [ik, iv] of Object.entries(innerPairs)) {
              setAttrCaseInsensitive(out, ik, iv);
            }
            continue;
          }
        }
        setAttrCaseInsensitive(out, key, coerceKmlValue(val));
      } else if (cells.length === 3) {
        const c0 = cleanCellText(cells[0]);
        const c1 = cleanCellText(cells[1]);
        const c2 = cleanCellText(cells[2]);
        if (/^[:=\-—]$/.test(c1) && c0 && c0.length <= 100) {
          const key = c0.replace(/[:=]\s*$/, '').trim();
          if (!isGenericTableHeaderRow(key, c2)) {
            setAttrCaseInsensitive(out, key, coerceKmlValue(c2));
          }
        } else if (!c0 && c1 && c1.length <= 100) {
          const key = c1.replace(/[:=]\s*$/, '').trim();
          if (!isGenericTableHeaderRow(key, c2)) {
            setAttrCaseInsensitive(out, key, coerceKmlValue(c2));
          }
        }
      } else if (cells.length >= 4 && cells.length % 2 === 0) {
        const looksAlternating =
          cells[0].tagName === 'TH' ||
          Boolean(cells[0].querySelector('b, strong')) ||
          /[:=]\s*$/.test(cleanCellText(cells[0]));
        if (looksAlternating) {
          for (let i = 0; i < cells.length; i += 2) {
            const key = cleanCellText(cells[i]).replace(/[:=]\s*$/, '').trim();
            const val = cleanCellText(cells[i + 1]);
            if (key && key.length <= 100 && !isGenericTableHeaderRow(key, val)) {
              setAttrCaseInsensitive(out, key, coerceKmlValue(val));
            }
          }
        }
      }
    }

    // 3. Check definition lists (<dt>/<dd>)
    if (Object.keys(out).length === 0) {
      const dts = Array.from(htmlDoc.querySelectorAll('dt'));
      for (const dt of dts) {
        const dd = dt.nextElementSibling;
        if (dd && dd.tagName === 'DD') {
          const key = cleanCellText(dt).replace(/[:=]\s*$/, '').trim();
          const val = cleanCellText(dd);
          if (key && key.length <= 100) {
            setAttrCaseInsensitive(out, key, coerceKmlValue(val));
          }
        }
      }
    }

    // 4. Check inline or block <b>Key:</b> Value / <strong>Key</strong> Value markup
    if (Object.keys(out).length === 0 && htmlDoc.body) {
      const boldPairs = extractInlineBoldPairs(htmlDoc.body);
      if (boldPairs.length >= 2) {
        for (const [k, v] of boldPairs) {
          setAttrCaseInsensitive(out, k, coerceKmlValue(v));
        }
      }
    }

    // 5. Fallback: preserve HTML cell/block boundaries as tabs/newlines and parse Key: Value / Key = Value
    if (Object.keys(out).length === 0) {
      const textified = trimmed
        .replace(/<head[\s\S]*?<\/head>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/\s*(?:td|th)\s*>/gi, '\t')
        .replace(/<\/\s*(?:p|div|li|tr|h[1-6]|dt|dd)\s*>/gi, '\n')
        .replace(/<[^>]+>/g, '');
      const decoded = new DOMParser().parseFromString(textified, 'text/html').body.textContent ?? '';
      return parsePlainKeyValueLines(decoded);
    }

    return out;
  }

  return parsePlainKeyValueLines(trimmed);
}

function matchSingleKeyValueSegment(segment: string): [string, string] | null {
  const s = segment.replace(/\u00a0/g, ' ').trim();
  if (!s) return null;

  // 1. Tab-delimited 2-column row (e.g. from unparsed HTML table cells)
  if (s.includes('\t')) {
    const parts = s.split(/\t+/).map((p) => p.trim()).filter((p) => p.length > 0);
    if (parts.length === 2 && parts[0].length <= 80) {
      const key = parts[0].replace(/[:=]\s*$/, '').trim();
      if (key && !isGenericTableHeaderRow(key, parts[1])) return [key, parts[1]];
    }
  }

  // 2. Colon-separated Key: Value (ignoring URLs and bare numbers like timestamps)
  const colonMatch = s.match(/^([^:\r\n]{1,80}?)\s*:\s*(.*)$/);
  if (colonMatch) {
    const key = colonMatch[1].trim();
    const val = colonMatch[2].trim();
    if (key && !/^(?:https?|ftp|mailto)$/i.test(key) && !/^\d{1,2}$/.test(key) && !val.startsWith('//')) {
      return [key, val];
    }
  }

  // 3. Equals-separated Key = Value (common in Global Mapper / GIS exports)
  const eqMatch = s.match(/^([^=\r\n?&]{1,80}?)\s*=\s*(.*)$/);
  if (eqMatch) {
    const key = eqMatch[1].trim();
    const val = eqMatch[2].trim();
    if (key && !/^\d+$/.test(key)) {
      return [key, val];
    }
  }

  return null;
}

function parsePlainKeyValueLines(text: string): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\u00a0/g, ' ').trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return out;

  // Attempt 1: line-by-line Key: Value / Key = Value / Key\tValue
  const pairs: Array<[string, string]> = [];
  for (const line of lines) {
    const kv = matchSingleKeyValueSegment(line);
    if (kv) pairs.push(kv);
  }

  if (pairs.length >= 2 || (pairs.length === 1 && lines.length <= 2)) {
    for (const [k, v] of pairs) {
      setAttrCaseInsensitive(out, k, coerceKmlValue(v));
    }
    return out;
  }

  // Attempt 2: semicolon or pipe delimited pairs on a single paragraph line
  const joined = lines.join(' ');
  for (const delim of ['|', ';']) {
    if (joined.includes(delim)) {
      const segs = joined.split(delim).map((s) => s.trim()).filter(Boolean);
      const segPairs = segs.map(matchSingleKeyValueSegment).filter((p): p is [string, string] => p !== null);
      if (segPairs.length >= 2 && segPairs.length >= Math.ceil(segs.length * 0.6)) {
        for (const [k, v] of segPairs) {
          setAttrCaseInsensitive(out, k, coerceKmlValue(v));
        }
        return out;
      }
    }
  }

  // Attempt 3: multiple inline "FieldName: Value FieldName2: Value2" or "Field = Value Field2 = Value2" on one line
  const tokenRegex = /(?:^|\s)([A-Za-z][A-Za-z0-9_ /#-]{0,36}?)\s*([:=])\s*(?!\/\/)/g;
  const matches: Array<{ key: string; fullStart: number; valStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(joined)) !== null) {
    const key = m[1].trim();
    if (!key || /^(?:https?|ftp|mailto)$/i.test(key)) continue;
    matches.push({
      key,
      fullStart: m.index,
      valStart: m.index + m[0].length,
    });
  }
  if (matches.length >= 3) {
    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      const next = matches[i + 1];
      const rawVal = joined.slice(cur.valStart, next ? next.fullStart : joined.length).trim();
      setAttrCaseInsensitive(out, cur.key, coerceKmlValue(rawVal));
    }
    return out;
  }

  out.description = lines.join('\n');
  return out;
}

function parseKmlCoordString(coordText: string): { pts: LonLat[]; zVals: number[] } {
  const rawCoords = coordText
    .trim()
    .split(/\s+/)
    .map((c) => c.split(',').map(Number))
    .filter((arr) => arr.length >= 2 && Number.isFinite(arr[0]) && Number.isFinite(arr[1]));

  const pts: LonLat[] = rawCoords.map((arr) =>
    arr.length >= 3 && Number.isFinite(arr[2])
      ? ([arr[0], arr[1], arr[2]] as unknown as LonLat)
      : [arr[0], arr[1]]
  );
  const zVals = rawCoords
    .filter((arr) => arr.length >= 3 && Number.isFinite(arr[2]) && arr[2] !== 0)
    .map((arr) => arr[2]);

  return { pts, zVals };
}

function extractKmlGeometries(
  container: Element
): Array<{ geometry: GeoFeature['geometry']; zVals: number[] }> {
  const results: Array<{ geometry: GeoFeature['geometry']; zVals: number[] }> = [];

  const walk = (el: Element) => {
    for (let i = 0; i < el.children.length; i++) {
      const child = el.children[i];
      const tag = child.localName.toLowerCase();

      if (tag === 'multigeometry') {
        walk(child);
      } else if (tag === 'polygon') {
        const rings: LonLat[][] = [];
        const allZ: number[] = [];

        const outerEls = findDirectChildrenByLocalName(child, 'outerboundaryis');
        const outerCoordEl =
          (outerEls[0] ? findAllByLocalName(outerEls[0], 'coordinates')[0] : null) ??
          findAllByLocalName(child, 'coordinates')[0];
        if (outerCoordEl?.textContent) {
          const { pts, zVals } = parseKmlCoordString(outerCoordEl.textContent);
          if (pts.length >= 3) {
            rings.push(pts);
            allZ.push(...zVals);
          }
        }

        const innerEls = findDirectChildrenByLocalName(child, 'innerboundaryis');
        for (const inner of innerEls) {
          const innerCoordEl = findAllByLocalName(inner, 'coordinates')[0];
          if (innerCoordEl?.textContent) {
            const { pts, zVals } = parseKmlCoordString(innerCoordEl.textContent);
            if (pts.length >= 3) {
              rings.push(pts);
              allZ.push(...zVals);
            }
          }
        }

        if (rings.length > 0) {
          results.push({ geometry: { type: 'Polygon', coordinates: rings }, zVals: allZ });
        }
      } else if (tag === 'linestring' || tag === 'linearring') {
        const coordEl = findAllByLocalName(child, 'coordinates')[0];
        if (coordEl?.textContent) {
          const { pts, zVals } = parseKmlCoordString(coordEl.textContent);
          if (pts.length >= 2) {
            results.push({ geometry: { type: 'LineString', coordinates: pts }, zVals });
          }
        }
      } else if (tag === 'point') {
        const coordEl = findAllByLocalName(child, 'coordinates')[0];
        if (coordEl?.textContent) {
          const { pts, zVals } = parseKmlCoordString(coordEl.textContent);
          if (pts.length >= 1) {
            results.push({ geometry: { type: 'Point', coordinates: pts[0] }, zVals });
          }
        }
      } else if (tag === 'track') {
        const coordEls = findDirectChildrenByLocalName(child, 'coord');
        const pts: LonLat[] = [];
        const zVals: number[] = [];
        for (const ce of coordEls) {
          const parts = (ce.textContent ?? '').trim().split(/\s+/).map(Number);
          if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
            if (parts.length >= 3 && Number.isFinite(parts[2])) {
              pts.push([parts[0], parts[1], parts[2]] as unknown as LonLat);
              if (parts[2] !== 0) zVals.push(parts[2]);
            } else {
              pts.push([parts[0], parts[1]]);
            }
          }
        }
        if (pts.length >= 2) {
          results.push({ geometry: { type: 'LineString', coordinates: pts }, zVals });
        } else if (pts.length === 1) {
          results.push({ geometry: { type: 'Point', coordinates: pts[0] }, zVals });
        }
      }
    }
  };

  walk(container);

  // Fallback for non-standard Placemark with bare <coordinates>
  if (results.length === 0) {
    const coordEl = findAllByLocalName(container, 'coordinates')[0];
    if (coordEl?.textContent) {
      const { pts, zVals } = parseKmlCoordString(coordEl.textContent);
      if (pts.length === 1) {
        results.push({ geometry: { type: 'Point', coordinates: pts[0] }, zVals });
      } else if (pts.length >= 2) {
        results.push({ geometry: { type: 'LineString', coordinates: pts }, zVals });
      }
    }
  }

  return results;
}

function parseKmlFeatures(text: string, units: UnitsSystem = 'metric'): GeoFeature[] {
  const doc = parseKmlXmlDocument(text);
  const features: GeoFeature[] = [];

  // Index document-level <Schema> <SimpleField> metadata (displayName + data type)
  const schemasByKey = new Map<string, Map<string, KmlSchemaField>>();
  const globalFields = new Map<string, KmlSchemaField>();

  const schemaEls = findAllByLocalName(doc, 'Schema');
  for (const schemaEl of schemaEls) {
    const fieldMap = new Map<string, KmlSchemaField>();
    const simpleFields = findAllByLocalName(schemaEl, 'SimpleField');
    for (const sf of simpleFields) {
      const fieldName = sf.getAttribute('name')?.trim();
      if (!fieldName) continue;
      const rawDisplay = findDirectChildText(sf, 'displayName');
      const displayName = rawDisplay ? stripSimpleHtml(rawDisplay) : undefined;
      const fieldType = sf.getAttribute('type')?.trim() || undefined;
      const info: KmlSchemaField = {
        name: fieldName,
        displayName: displayName || undefined,
        type: fieldType,
      };
      fieldMap.set(fieldName.toLowerCase(), info);
      if (!globalFields.has(fieldName.toLowerCase())) {
        globalFields.set(fieldName.toLowerCase(), info);
      }
    }
    const schemaId = schemaEl.getAttribute('id')?.trim();
    const schemaName = schemaEl.getAttribute('name')?.trim();
    if (schemaId) {
      schemasByKey.set(schemaId.toLowerCase(), fieldMap);
      schemasByKey.set(`#${schemaId.toLowerCase()}`, fieldMap);
    }
    if (schemaName) {
      schemasByKey.set(schemaName.toLowerCase(), fieldMap);
      schemasByKey.set(`#${schemaName.toLowerCase()}`, fieldMap);
    }
  }

  const placemarks = findAllByLocalName(doc, 'Placemark');
  placemarks.forEach((pm, idx) => {
    const props: Record<string, string | number | boolean | null> = {};

    // 1. Placemark <name>
    const pmName = findDirectChildText(pm, 'name')?.trim();
    if (pmName) {
      setAttrCaseInsensitive(props, 'name', pmName);
    }

    // 2. <ExtendedData> (SchemaData/SimpleData, SimpleArrayData, Data/value, custom tags)
    const extDataEls = findDirectChildrenByLocalName(pm, 'ExtendedData');
    for (const ext of extDataEls) {
      // 2a. <SchemaData> -> <SimpleData> & <SimpleArrayData>
      const schemaDataEls = findDirectChildrenByLocalName(ext, 'SchemaData');
      for (const sd of schemaDataEls) {
        const schemaUrl = (sd.getAttribute('schemaUrl') ?? '').trim().toLowerCase();
        const schemaKey = schemaUrl.includes('#') ? schemaUrl.slice(schemaUrl.indexOf('#')) : schemaUrl;
        const schemaMap =
          schemasByKey.get(schemaUrl) ??
          schemasByKey.get(schemaKey) ??
          schemasByKey.get(schemaKey.replace(/^#/, ''));

        const simpleDataEls = findDirectChildrenByLocalName(sd, 'SimpleData');
        for (const sde of simpleDataEls) {
          const rawName = sde.getAttribute('name')?.trim();
          if (!rawName) continue;
          const meta = schemaMap?.get(rawName.toLowerCase()) ?? globalFields.get(rawName.toLowerCase());
          const key = meta?.displayName || rawName;
          const val = coerceKmlValue(sde.textContent ?? '', meta?.type);
          setAttrCaseInsensitive(props, key, val, true);
        }

        const arrayDataEls = findDirectChildrenByLocalName(sd, 'SimpleArrayData');
        for (const ade of arrayDataEls) {
          const rawName = ade.getAttribute('name')?.trim();
          if (!rawName) continue;
          const vals = findDirectChildrenByLocalName(ade, 'value')
            .map((v) => (v.textContent ?? '').trim())
            .filter(Boolean);
          setAttrCaseInsensitive(props, rawName, vals.join(', '), true);
        }
      }

      // 2b. <Data name="..."><displayName>...</displayName><value>...</value></Data>
      const dataEls = findDirectChildrenByLocalName(ext, 'Data');
      for (const de of dataEls) {
        const rawName = de.getAttribute('name')?.trim();
        const disp = findDirectChildText(de, 'displayName');
        const key = (disp ? stripSimpleHtml(disp) : '') || rawName || '';
        if (!key) continue;
        const valueEl = findDirectChildrenByLocalName(de, 'value')[0];
        const rawVal = valueEl ? valueEl.textContent ?? '' : de.textContent ?? '';
        setAttrCaseInsensitive(props, key, coerceKmlValue(rawVal), true);
      }

      // 2c. Arbitrary custom namespace XML elements directly inside <ExtendedData>
      for (let i = 0; i < ext.children.length; i++) {
        const child = ext.children[i];
        const tag = child.localName.toLowerCase();
        if (tag === 'schemadata' || tag === 'data') continue;
        if (child.children.length === 0) {
          setAttrCaseInsensitive(props, child.localName, coerceKmlValue(child.textContent ?? ''), true);
        } else {
          for (let j = 0; j < child.children.length; j++) {
            const grand = child.children[j];
            if (grand.children.length === 0) {
              setAttrCaseInsensitive(props, grand.localName, coerceKmlValue(grand.textContent ?? ''), true);
            }
          }
        }
      }
    }

    // 3. <description> HTML attribute tables, definition lists, or Key: Value lines
    const descEl = findDirectChildrenByLocalName(pm, 'description')[0];
    if (descEl) {
      let descText = '';
      if (descEl.children.length > 0) {
        const serializer = new XMLSerializer();
        descText = Array.from(descEl.childNodes)
          .map((n) => (n.nodeType === 1 ? serializer.serializeToString(n) : n.textContent ?? ''))
          .join('');
      } else {
        descText = descEl.textContent ?? '';
      }
      if (descText.trim()) {
        const descAttrs = extractKmlDescriptionAttributes(descText);
        for (const [k, v] of Object.entries(descAttrs)) {
          setAttrCaseInsensitive(props, k, v, false);
        }
      }
    }

    // 3b. Unpack HTML attribute tables or multi-pair blocks embedded inside ExtendedData fields (e.g. PopupInfo / description)
    for (const [existingKey, existingVal] of Object.entries({ ...props })) {
      if (typeof existingVal !== 'string' || existingVal.length < 16) continue;
      const looksHtmlOrMultiPair =
        /<(?:table|tr|td|th|br|b|strong|div|p|ul|li|dl)\b/i.test(existingVal) ||
        /&lt;(?:table|tr|td|th|br|b|strong)\b/i.test(existingVal) ||
        /^(?:description|popupinfo|popup|balloon|info|html|attributes)$/i.test(existingKey);
      if (!looksHtmlOrMultiPair) continue;

      const unpacked = extractKmlDescriptionAttributes(existingVal);
      const unpackedKeys = Object.keys(unpacked).filter((k) => k.toLowerCase() !== 'description');
      if (unpackedKeys.length >= 2) {
        delete props[existingKey];
        for (const [uk, uv] of Object.entries(unpacked)) {
          setAttrCaseInsensitive(props, uk, uv, false);
        }
      }
    }

    if (Object.keys(props).length === 0) {
      props.name = `Placemark ${idx + 1}`;
    }

    // 4. Extract geometries (supports Polygon with holes, MultiGeometry, LineString, Point, gx:Track)
    const geoms = extractKmlGeometries(pm);
    geoms.forEach((g, partIdx) => {
      const featProps: Record<string, string | number | boolean | null> = { ...props };
      const hasElevAttr = Object.keys(featProps).some((k) =>
        ['elevation_m', 'elevation_ft', 'elev_m', 'elev_ft'].includes(k.toLowerCase())
      );
      if (g.zVals.length > 0 && !hasElevAttr) {
        const avgElevM = g.zVals.reduce((s, v) => s + v, 0) / g.zVals.length;
        const elevAttr = elevationAttributeForUnits(avgElevM, units);
        featProps[elevAttr.key] = elevAttr.value;
      }
      features.push({
        id: geoms.length > 1 ? `kml-${idx + 1}-${partIdx + 1}` : `kml-${idx + 1}`,
        geometry: g.geometry,
        properties: featProps,
      });
    });
  });

  return features;
}

/** Parse an imported binary KMZ archive (extracting its embedded KML) into a GISLayer */
export async function parseImportedKMZFile(
  filename: string,
  data: ArrayBuffer,
  units: UnitsSystem = 'metric'
): Promise<GISLayer> {
  const zip = await JSZip.loadAsync(data);
  const kmlNames = Object.keys(zip.files).filter(
    (name) => !zip.files[name].dir && name.toLowerCase().endsWith('.kml')
  );
  if (kmlNames.length === 0) {
    throw new Error('KMZ archive does not contain a .kml file');
  }
  // Prefer doc.kml if present, otherwise first .kml file
  const primaryName =
    kmlNames.find((n) => n.toLowerCase() === 'doc.kml' || n.toLowerCase().endsWith('/doc.kml')) ??
    kmlNames[0];
  const kmlText = await zip.files[primaryName].async('string');
  const layer = parseImportedVectorFile(filename.replace(/\.kmz$/i, '.kml'), kmlText, units);
  return {
    ...layer,
    name: filename.replace(/\.[^.]+$/, ''),
    format: 'KMZ',
  };
}

/** Parse imported GeoJSON, KML, GPX, or CSV/WKT text into a new GISLayer */
export function parseImportedVectorFile(
  filename: string,
  text: string,
  units: UnitsSystem = 'metric'
): GISLayer {
  const lower = filename.toLowerCase();
  const baseName = filename.replace(/\.[^.]+$/, '');
  const features: GeoFeature[] = [];
  let format = 'GeoJSON';

  if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
    format = 'GeoJSON';
    const parsed = JSON.parse(text);
    const list = parsed.type === 'FeatureCollection' ? parsed.features : [parsed];
    list.forEach((raw: Record<string, unknown>, idx: number) => {
      const geom = raw.geometry as GeoFeature['geometry'] | undefined;
      if (!geom) return;
      if (geom.type === 'Point' || geom.type === 'LineString' || geom.type === 'Polygon') {
        features.push({
          id: String(raw.id ?? `imp-${idx + 1}`),
          geometry: geom,
          properties: (raw.properties as GeoFeature['properties']) ?? { name: `${baseName} #${idx + 1}` },
        });
      }
    });
  } else if (lower.endsWith('.kml')) {
    format = 'KML';
    features.push(...parseKmlFeatures(text, units));
  } else if (lower.endsWith('.gpx')) {
    format = 'GPX';
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const wpts = Array.from(doc.querySelectorAll('wpt'));
    wpts.forEach((w, idx) => {
      const lat = Number(w.getAttribute('lat'));
      const lon = Number(w.getAttribute('lon'));
      const ele = Number(w.querySelector('ele')?.textContent ?? NaN);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const props: Record<string, string | number> = {
          name: w.querySelector('name')?.textContent ?? `Waypoint ${idx + 1}`,
        };
        if (Number.isFinite(ele)) {
          const elevAttr = elevationAttributeForUnits(ele, units);
          props[elevAttr.key] = elevAttr.value;
        }
        features.push({
          id: `gpx-wpt-${idx + 1}`,
          geometry: {
            type: 'Point',
            coordinates: Number.isFinite(ele) ? ([lon, lat, ele] as unknown as LonLat) : [lon, lat],
          },
          properties: props,
        });
      }
    });
    const trks = Array.from(doc.querySelectorAll('trk'));
    trks.forEach((t, idx) => {
      const trkPts = Array.from(t.querySelectorAll('trkpt'))
        .map((pt) => {
          const lon = Number(pt.getAttribute('lon'));
          const lat = Number(pt.getAttribute('lat'));
          const ele = Number(pt.querySelector('ele')?.textContent ?? NaN);
          return { lon, lat, ele };
        })
        .filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat));
      const pts: LonLat[] = trkPts.map((p) =>
        Number.isFinite(p.ele) ? ([p.lon, p.lat, p.ele] as unknown as LonLat) : [p.lon, p.lat]
      );
      const eles = trkPts.filter((p) => Number.isFinite(p.ele)).map((p) => p.ele);
      const props: Record<string, string | number> = {
        name: t.querySelector('name')?.textContent ?? `GPS Track ${idx + 1}`,
      };
      if (eles.length > 0) {
        const avgEleM = eles.reduce((s, v) => s + v, 0) / eles.length;
        const elevAttr = elevationAttributeForUnits(avgEleM, units);
        props[elevAttr.key] = elevAttr.value;
      }
      if (pts.length >= 2) {
        features.push({
          id: `gpx-trk-${idx + 1}`,
          geometry: { type: 'LineString', coordinates: pts },
          properties: props,
        });
      }
    });
  } else if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    format = 'CSV/WKT';
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length >= 2) {
      const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase());
      const lonIdx = headers.findIndex((h) => ['lon', 'lng', 'longitude', 'x'].includes(h));
      const latIdx = headers.findIndex((h) => ['lat', 'latitude', 'y'].includes(h));
      const wktIdx = headers.findIndex((h) => h === 'wkt' || h === 'geometry');
      lines.slice(1).forEach((line, idx) => {
        const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
        const props: Record<string, string | number> = {};
        headers.forEach((h, i) => {
          const rawVal = cols[i] ?? '';
          const numVal = rawVal !== '' ? Number(rawVal) : NaN;
          props[h] = Number.isFinite(numVal) ? numVal : rawVal;
        });
        if (lonIdx >= 0 && latIdx >= 0) {
          const lon = Number(cols[lonIdx]);
          const lat = Number(cols[latIdx]);
          if (Number.isFinite(lon) && Number.isFinite(lat)) {
            features.push({ id: `csv-${idx + 1}`, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props });
          }
        } else if (wktIdx >= 0 && cols[wktIdx]) {
          const m = cols[wktIdx].match(/POINT\s*(?:Z\s*)?\(\s*([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?\s*\)/i);
          if (m) {
            const z = m[3] !== undefined ? Number(m[3]) : NaN;
            if (Number.isFinite(z)) {
              const elevAttr = elevationAttributeForUnits(z, units);
              props[elevAttr.key] = elevAttr.value;
            }
            features.push({
              id: `csv-${idx + 1}`,
              geometry: {
                type: 'Point',
                coordinates: Number.isFinite(z)
                  ? ([Number(m[1]), Number(m[2]), z] as unknown as LonLat)
                  : [Number(m[1]), Number(m[2])],
              },
              properties: props,
            });
          }
        }
      });
    }
  }

  const geomType: GeometryType = features[0]?.geometry.type ?? 'Point';
  const firstPropKeys = features[0] ? Object.keys(features[0].properties) : [];
  const defaultLabelField =
    firstPropKeys.find((k) => k.toLowerCase() === 'name') ?? firstPropKeys[0] ?? 'name';

  return {
    id: `imported-${Date.now()}`,
    name: baseName,
    kind: 'vector',
    group: 'Imported Layers',
    visible: true,
    opacity: 0.92,
    blendMode: 'source-over',
    crs: 'EPSG:4326',
    format,
    geometryType: geomType,
    features,
    symbology: {
      mode: 'single',
      strokeColor: '#0ea5e9',
      fillColor: '#0ea5e9',
      fillOpacity: 0.25,
      strokeWidth: 2,
      pointRadius: 5,
      labelField: defaultLabelField,
      showLabels: false,
      rules: [],
    },
  };
}
