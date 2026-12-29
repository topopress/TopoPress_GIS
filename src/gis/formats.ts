/**
 * Geospatial Format Import / Export Registry & Parsers
 * Supports:
 * - Vector: GeoJSON, Shapefile (.shp/.dbf/.shx), GeoPackage (.gpkg), KML/KMZ, GPX, CSV/WKT
 * - Raster/Grid: GeoTIFF, COG, JPG/PNG + World Files (.jgw/.pgw), ASCII Grid DEM (.asc), MBTiles
 * - Web Project Manifest (.topopress.json + ZIP bundle)
 */
import JSZip from 'jszip';
import type { BBox, GeoFeature, GeometryType, GISLayer, LonLat, WebProjectManifest } from './types';
import { sampleElevationGrid } from './elevation';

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
          return `    <Placemark><name>${title}</name><description>${desc}</description>${geomXml}</Placemark>`;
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

/** Generate an ESRI ASCII Grid (.asc) DEM from the 3DEP terrain engine */
export async function exportASCIIGridText(bbox: BBox, cols = 80, rows = 60): Promise<string> {
  const grid = await sampleElevationGrid(bbox, cols, rows, false);
  const cellSize = (bbox.maxLon - bbox.minLon) / cols;
  const header = [
    `ncols         ${cols}`,
    `nrows         ${rows}`,
    `xllcorner     ${bbox.minLon.toFixed(6)}`,
    `yllcorner     ${bbox.minLat.toFixed(6)}`,
    `cellsize      ${cellSize.toFixed(8)}`,
    `NODATA_value  -9999`,
  ].join('\n');
  const lines: string[] = [header];
  for (let r = 0; r < rows; r++) {
    const rowVals: string[] = [];
    for (let c = 0; c < cols; c++) {
      rowVals.push(grid.values[r * cols + c].toFixed(2));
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

/** Parse imported GeoJSON, KML, GPX, or CSV/WKT text into a new GISLayer */
export function parseImportedVectorFile(filename: string, text: string): GISLayer {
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
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const placemarks = Array.from(doc.querySelectorAll('Placemark'));
    placemarks.forEach((pm, idx) => {
      const name = pm.querySelector('name')?.textContent?.trim() ?? `Placemark ${idx + 1}`;
      const coordText = pm.querySelector('coordinates')?.textContent?.trim() ?? '';
      const rawCoords = coordText
        .split(/\s+/)
        .map((c) => c.split(',').map(Number))
        .filter((arr) => arr.length >= 2 && Number.isFinite(arr[0]) && Number.isFinite(arr[1]));
      const pts: LonLat[] = rawCoords.map((arr) =>
        arr.length >= 3 && Number.isFinite(arr[2]) ? ([arr[0], arr[1], arr[2]] as unknown as LonLat) : [arr[0], arr[1]]
      );
      const zVals = rawCoords.filter((arr) => arr.length >= 3 && Number.isFinite(arr[2]) && arr[2] !== 0).map((a) => a[2]);
      const baseProps: Record<string, string | number> =
        zVals.length > 0
          ? { name, elevation_m: Number((zVals.reduce((s, v) => s + v, 0) / zVals.length).toFixed(2)) }
          : { name };
      if (pts.length === 1) {
        features.push({ id: `kml-${idx + 1}`, geometry: { type: 'Point', coordinates: pts[0] }, properties: baseProps });
      } else if (pm.querySelector('Polygon') && pts.length >= 3) {
        features.push({ id: `kml-${idx + 1}`, geometry: { type: 'Polygon', coordinates: [pts] }, properties: baseProps });
      } else if (pts.length >= 2) {
        features.push({ id: `kml-${idx + 1}`, geometry: { type: 'LineString', coordinates: pts }, properties: baseProps });
      }
    });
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
        if (Number.isFinite(ele)) props.elevation_m = Number(ele.toFixed(2));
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
        props.elevation_m = Number((eles.reduce((s, v) => s + v, 0) / eles.length).toFixed(2));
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
            if (Number.isFinite(z)) props.elevation_m = z;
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
      labelField: 'name',
      showLabels: false,
      rules: [],
    },
  };
}
