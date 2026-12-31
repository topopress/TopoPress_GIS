/**
 * Multi-Layer Vector Attribute Merger & OGC GeoPackage (.gpkg) / Merged KMZ / GeoJSON / CSV-WKT Exporter
 *
 * Combines multiple vector layers of ANY geometry types (Point, LineString, Polygon) into a single
 * output file while computing the union of all attribute Key-Value pairs across layers.
 */
import JSZip from 'jszip';
import type { BBox, GeoFeature, GeometryType, GISLayer, LonLat } from './types';
import { getSqlJs } from './mbtilesStore';

export type AttrValue = string | number | boolean | null;

export interface MergedAttributeColumn {
  /** Original human-readable key name */
  key: string;
  /** Safe unique SQLite column identifier */
  sqlName: string;
  /** Inferred SQLite / GeoPackage column type */
  sqlType: 'INTEGER' | 'REAL' | 'BOOLEAN' | 'TEXT';
  /** Inferred KML SimpleField type */
  kmlType: 'int' | 'double' | 'bool' | 'string';
}

export interface MergedVectorFeature {
  id: string;
  sourceLayerId: string;
  sourceLayerName: string;
  strokeColor: string;
  fillColor: string;
  fillOpacity: number;
  strokeWidth: number;
  geometry: GeoFeature['geometry'];
  /** Normalized properties containing every key in `columns` (missing keys are null) */
  properties: Record<string, AttrValue>;
}

export interface MergedVectorDataset {
  features: MergedVectorFeature[];
  columns: MergedAttributeColumn[];
  geometryTypes: GeometryType[];
  bbox: BBox;
  sourceLayerNames: string[];
}

function sanitizeSqlIdentifier(raw: string, usedLower: Set<string>): string {
  const reserved = new Set(['fid', 'geom', 'geometry', 'oid', 'rowid', '_rowid_']);
  let base = raw
    .trim()
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base || /^\d/.test(base)) {
    base = `attr_${base || 'field'}`;
  }
  if (reserved.has(base.toLowerCase())) {
    base = `${base}_val`;
  }
  let candidate = base;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix++}`;
  }
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

function sanitizeTableName(raw: string): string {
  let base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base || /^\d/.test(base)) {
    base = `layer_${base || 'features'}`;
  }
  if (base.startsWith('gpkg_') || base.startsWith('sqlite_')) {
    base = `tp_${base}`;
  }
  return base.slice(0, 60);
}

/**
 * Merges 1 or more vector layers (even with mixed Point/LineString/Polygon geometries
 * and differing Key-Value attribute tables) into a single unified dataset whose
 * attribute table is the union of all keys across all input layers.
 */
export function mergeVectorLayersForExport(layers: GISLayer[]): MergedVectorDataset {
  const vectorLayers = layers.filter(
    (l) => l.kind === 'vector' && Array.isArray(l.features) && l.features.length > 0
  );

  // 1. Collect the ordered union of all attribute keys (case-insensitive dedup while preserving first spelling)
  const keyCanonicalByLower = new Map<string, string>();
  const orderedKeys: string[] = [];

  const registerKey = (rawKey: string): string => {
    const clean = rawKey.trim();
    const lower = clean.toLowerCase();
    const existing = keyCanonicalByLower.get(lower);
    if (existing) return existing;
    keyCanonicalByLower.set(lower, clean);
    orderedKeys.push(clean);
    return clean;
  };

  // Always place `source_layer` first when combining multiple layers (or if already present)
  if (vectorLayers.length > 1) {
    registerKey('source_layer');
  }

  for (const layer of vectorLayers) {
    for (const f of layer.features ?? []) {
      for (const k of Object.keys(f.properties ?? {})) {
        if (k.trim()) registerKey(k);
      }
    }
  }

  // Track value types per canonical key across all features
  const typeStats = new Map<
    string,
    { hasInt: boolean; hasFloat: boolean; hasBool: boolean; hasText: boolean }
  >();
  for (const k of orderedKeys) {
    typeStats.set(k, { hasInt: false, hasFloat: false, hasBool: false, hasText: false });
  }

  const geomTypeSet = new Set<GeometryType>();
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const expandCoord = (coord: LonLat) => {
    const lon = coord[0];
    const lat = coord[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };

  const mergedFeatures: MergedVectorFeature[] = [];

  for (const layer of vectorLayers) {
    const strokeColor = layer.symbology?.strokeColor ?? '#10b981';
    const fillColor = layer.symbology?.fillColor ?? strokeColor;
    const fillOpacity = layer.symbology?.fillOpacity ?? 0.28;
    const strokeWidth = layer.symbology?.strokeWidth ?? 2;

    for (const f of layer.features ?? []) {
      geomTypeSet.add(f.geometry.type);
      if (f.geometry.type === 'Point') {
        expandCoord(f.geometry.coordinates as LonLat);
      } else if (f.geometry.type === 'LineString') {
        for (const pt of f.geometry.coordinates as LonLat[]) expandCoord(pt);
      } else if (f.geometry.type === 'Polygon') {
        for (const ring of f.geometry.coordinates as LonLat[][]) {
          for (const pt of ring) expandCoord(pt);
        }
      }

      // Build lookup by lowercase key for this feature
      const featLookup = new Map<string, AttrValue>();
      for (const [rawK, rawV] of Object.entries(f.properties ?? {})) {
        const clean = rawK.trim();
        if (!clean) continue;
        featLookup.set(clean.toLowerCase(), rawV === undefined ? null : rawV);
      }

      const normalizedProps: Record<string, AttrValue> = {};
      for (const k of orderedKeys) {
        let val: AttrValue = featLookup.has(k.toLowerCase()) ? featLookup.get(k.toLowerCase())! : null;
        if (k.toLowerCase() === 'source_layer' && (val === null || val === '')) {
          val = layer.name;
        }
        normalizedProps[k] = val;

        if (val !== null && val !== '') {
          const st = typeStats.get(k)!;
          if (typeof val === 'boolean') {
            st.hasBool = true;
          } else if (typeof val === 'number' && Number.isFinite(val)) {
            if (Number.isInteger(val) && Math.abs(val) <= 2147483647) st.hasInt = true;
            else st.hasFloat = true;
          } else {
            st.hasText = true;
          }
        }
      }

      mergedFeatures.push({
        id: f.id,
        sourceLayerId: layer.id,
        sourceLayerName: layer.name,
        strokeColor,
        fillColor,
        fillOpacity,
        strokeWidth,
        geometry: f.geometry,
        properties: normalizedProps,
      });
    }
  }

  const usedSqlLower = new Set<string>();
  const columns: MergedAttributeColumn[] = orderedKeys.map((key) => {
    const st = typeStats.get(key)!;
    let sqlType: MergedAttributeColumn['sqlType'] = 'TEXT';
    let kmlType: MergedAttributeColumn['kmlType'] = 'string';

    if (!st.hasText && !st.hasBool && (st.hasInt || st.hasFloat)) {
      if (st.hasFloat) {
        sqlType = 'REAL';
        kmlType = 'double';
      } else {
        sqlType = 'INTEGER';
        kmlType = 'int';
      }
    } else if (!st.hasText && !st.hasInt && !st.hasFloat && st.hasBool) {
      sqlType = 'BOOLEAN';
      kmlType = 'bool';
    }

    return {
      key,
      sqlName: sanitizeSqlIdentifier(key, usedSqlLower),
      sqlType,
      kmlType,
    };
  });

  const bbox: BBox =
    Number.isFinite(minLon) && Number.isFinite(maxLon) && Number.isFinite(minLat) && Number.isFinite(maxLat)
      ? { minLon, minLat, maxLon, maxLat }
      : { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 };

  return {
    features: mergedFeatures,
    columns,
    geometryTypes: Array.from(geomTypeSet),
    bbox,
    sourceLayerNames: vectorLayers.map((l) => l.name),
  };
}

/** Ensure a polygon ring is closed (first coordinate === last coordinate) */
function ensureClosedRing(ring: LonLat[]): LonLat[] {
  if (ring.length === 0) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return ring;
  return [...ring, [first[0], first[1]]];
}

/** Encode a GeoFeature geometry into a genuine OGC GeoPackage Binary (GPB) BLOB (WGS84 / EPSG:4326) */
function encodeGeoPackageBinary(geometry: GeoFeature['geometry'], srsId = 4326): Uint8Array {
  // Compute XY envelope and WKB byte length
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const track = (pt: LonLat) => {
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[1] > maxY) maxY = pt[1];
  };

  let wkbByteLen = 0;
  let closedRings: LonLat[][] = [];

  if (geometry.type === 'Point') {
    track(geometry.coordinates as LonLat);
    // byteOrder(1) + type(4) + x(8) + y(8) = 21
    wkbByteLen = 21;
  } else if (geometry.type === 'LineString') {
    const pts = geometry.coordinates as LonLat[];
    for (const pt of pts) track(pt);
    // byteOrder(1) + type(4) + numPoints(4) + N*16
    wkbByteLen = 9 + pts.length * 16;
  } else {
    const rings = geometry.coordinates as LonLat[][];
    closedRings = rings.filter((r) => r.length >= 3).map(ensureClosedRing);
    for (const r of closedRings) {
      for (const pt of r) track(pt);
    }
    // byteOrder(1) + type(4) + numRings(4) + sum(4 + ringLen*16)
    wkbByteLen = 9 + closedRings.reduce((sum, r) => sum + 4 + r.length * 16, 0);
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 0;
    minY = 0;
    maxY = 0;
  }

  // GPB header: magic(2) + version(1) + flags(1) + srs_id(4) + XY envelope(32) = 40 bytes
  const headerLen = 40;
  const buf = new ArrayBuffer(headerLen + wkbByteLen);
  const view = new DataView(buf);
  let off = 0;

  // Magic "GP"
  view.setUint8(off++, 0x47);
  view.setUint8(off++, 0x50);
  // Version 0
  view.setUint8(off++, 0x00);
  // Flags: bit 0 = 1 (little-endian), bits 1-3 = 1 (XY envelope) => 0x03
  view.setUint8(off++, 0x03);
  // SRS ID (EPSG:4326)
  view.setInt32(off, srsId, true);
  off += 4;
  // Envelope [minX, maxX, minY, maxY]
  view.setFloat64(off, minX, true);
  off += 8;
  view.setFloat64(off, maxX, true);
  off += 8;
  view.setFloat64(off, minY, true);
  off += 8;
  view.setFloat64(off, maxY, true);
  off += 8;

  // Standard ISO/OGC WKB (little-endian)
  view.setUint8(off++, 1); // NDR little-endian
  if (geometry.type === 'Point') {
    const [lon, lat] = geometry.coordinates as LonLat;
    view.setUint32(off, 1, true); // wkbPoint
    off += 4;
    view.setFloat64(off, lon, true);
    off += 8;
    view.setFloat64(off, lat, true);
  } else if (geometry.type === 'LineString') {
    const pts = geometry.coordinates as LonLat[];
    view.setUint32(off, 2, true); // wkbLineString
    off += 4;
    view.setUint32(off, pts.length, true);
    off += 4;
    for (const [lon, lat] of pts) {
      view.setFloat64(off, lon, true);
      off += 8;
      view.setFloat64(off, lat, true);
      off += 8;
    }
  } else {
    view.setUint32(off, 3, true); // wkbPolygon
    off += 4;
    view.setUint32(off, closedRings.length, true);
    off += 4;
    for (const ring of closedRings) {
      view.setUint32(off, ring.length, true);
      off += 4;
      for (const [lon, lat] of ring) {
        view.setFloat64(off, lon, true);
        off += 8;
        view.setFloat64(off, lat, true);
        off += 8;
      }
    }
  }

  return new Uint8Array(buf);
}

export interface GeoPackageExportResult {
  blob: Blob;
  featureCount: number;
  fieldCount: number;
  layerCount: number;
  geometryTypes: GeometryType[];
  tableName: string;
}

/**
 * Exports 1 or more vector layers (including mixed Point/LineString/Polygon geometries
 * with heterogeneous attribute schemas) into a single standards-compliant OGC GeoPackage (.gpkg)
 * SQLite 3 database with merged attributes.
 */
export async function exportLayersToGeoPackageBlob(
  layers: GISLayer[],
  exportName: string
): Promise<GeoPackageExportResult> {
  const merged = mergeVectorLayersForExport(layers);
  if (merged.features.length === 0) {
    throw new Error('No vector features found in the selected layers to export.');
  }

  const SQL = await getSqlJs();
  const db = new SQL.Database();

  try {
    // Official OGC GeoPackage 1.3.1 SQLite header identifiers
    db.run('PRAGMA application_id = 1196444487;'); // 0x47504B47 ('GPKG')
    db.run('PRAGMA user_version = 10301;');

    // 1. Required OGC GeoPackage metadata tables
    db.run(`
      CREATE TABLE gpkg_spatial_ref_sys (
        srs_name TEXT NOT NULL,
        srs_id INTEGER NOT NULL PRIMARY KEY,
        organization TEXT NOT NULL,
        organization_coordsys_id INTEGER NOT NULL,
        definition TEXT NOT NULL,
        description TEXT
      );
      CREATE TABLE gpkg_contents (
        table_name TEXT NOT NULL PRIMARY KEY,
        data_type TEXT NOT NULL,
        identifier TEXT UNIQUE,
        description TEXT DEFAULT '',
        last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        min_x DOUBLE,
        min_y DOUBLE,
        max_x DOUBLE,
        max_y DOUBLE,
        srs_id INTEGER,
        CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
      );
      CREATE TABLE gpkg_geometry_columns (
        table_name TEXT NOT NULL,
        column_name TEXT NOT NULL,
        geometry_type_name TEXT NOT NULL,
        srs_id INTEGER NOT NULL,
        z TINYINT NOT NULL,
        m TINYINT NOT NULL,
        CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
        CONSTRAINT uk_gc_table_name UNIQUE (table_name),
        CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
        CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
      );
    `);

    const wgs84Wkt =
      'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]]';

    const insertSrs = db.prepare(
      'INSERT INTO gpkg_spatial_ref_sys (srs_name, srs_id, organization, organization_coordsys_id, definition, description) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertSrs.run([
      'Undefined cartesian SRS',
      -1,
      'NONE',
      -1,
      'undefined',
      'undefined cartesian coordinate reference system',
    ]);
    insertSrs.run([
      'Undefined geographic SRS',
      0,
      'NONE',
      0,
      'undefined',
      'undefined geographic coordinate reference system',
    ]);
    insertSrs.run(['WGS 84 geodetic', 4326, 'EPSG', 4326, wgs84Wkt, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid']);
    insertSrs.free();

    const tableName = sanitizeTableName(exportName || 'combined_features');
    const gpkgGeomType =
      merged.geometryTypes.length === 1
        ? merged.geometryTypes[0].toUpperCase() // POINT, LINESTRING, or POLYGON
        : 'GEOMETRY'; // Mixed Point + LineString + Polygon in one unified table

    // 2. Create unified feature table with merged attribute schema
    const colDefs = [
      '"fid" INTEGER PRIMARY KEY AUTOINCREMENT',
      `"geom" ${gpkgGeomType}`,
      ...merged.columns.map((c) => `"${c.sqlName}" ${c.sqlType}`),
    ];
    db.run(`CREATE TABLE "${tableName}" (${colDefs.join(', ')});`);

    // 3. Register feature table in gpkg_contents & gpkg_geometry_columns
    const nowIso = new Date().toISOString();
    const desc =
      merged.sourceLayerNames.length > 1
        ? `Combined from ${merged.sourceLayerNames.length} layers: ${merged.sourceLayerNames.join(', ')}`
        : `Exported from TopoPress GIS (${merged.sourceLayerNames[0] ?? exportName})`;

    const insertContents = db.prepare(
      'INSERT INTO gpkg_contents (table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insertContents.run([
      tableName,
      'features',
      exportName || tableName,
      desc,
      nowIso,
      merged.bbox.minLon,
      merged.bbox.minLat,
      merged.bbox.maxLon,
      merged.bbox.maxLat,
      4326,
    ]);
    insertContents.free();

    const insertGeomCol = db.prepare(
      'INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id, z, m) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertGeomCol.run([tableName, 'geom', gpkgGeomType, 4326, 0, 0]);
    insertGeomCol.free();

    // 4. Bulk-insert all features inside a single transaction
    const colNames = ['"geom"', ...merged.columns.map((c) => `"${c.sqlName}"`)];
    const placeholders = colNames.map(() => '?').join(', ');
    const insertFeat = db.prepare(
      `INSERT INTO "${tableName}" (${colNames.join(', ')}) VALUES (${placeholders})`
    );

    db.run('BEGIN TRANSACTION;');
    for (const f of merged.features) {
      const geomBlob = encodeGeoPackageBinary(f.geometry, 4326);
      const rowValues: Array<Uint8Array | string | number | null> = [geomBlob];
      for (const col of merged.columns) {
        const raw = f.properties[col.key];
        if (raw === null || raw === undefined || raw === '') {
          rowValues.push(null);
        } else if (col.sqlType === 'BOOLEAN') {
          rowValues.push(raw ? 1 : 0);
        } else if (col.sqlType === 'INTEGER') {
          rowValues.push(Math.round(Number(raw)));
        } else if (col.sqlType === 'REAL') {
          rowValues.push(Number(raw));
        } else {
          rowValues.push(String(raw));
        }
      }
      insertFeat.run(rowValues);
    }
    db.run('COMMIT;');
    insertFeat.free();

    const bytes = db.export();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'application/geopackage+sqlite3' });

    return {
      blob,
      featureCount: merged.features.length,
      fieldCount: merged.columns.length,
      layerCount: merged.sourceLayerNames.length,
      geometryTypes: merged.geometryTypes,
      tableName,
    };
  } finally {
    db.close();
  }
}

/** Convert CSS hex (#rrggbb) + opacity (0..1) into KML AABBGGRR color string */
function hexToKmlColor(hex: string, opacity = 1): string {
  let clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) clean = '10b981';
  const rr = clean.slice(0, 2);
  const gg = clean.slice(2, 4);
  const bb = clean.slice(4, 6);
  const aa = Math.max(0, Math.min(255, Math.round(opacity * 255)))
    .toString(16)
    .padStart(2, '0');
  return `${aa}${bb}${gg}${rr}`.toLowerCase();
}

/**
 * Exports 1 or more vector layers (even mixed Points/Lines/Polygons with different attribute tables)
 * into a unified KML 2.2 document with a shared merged <Schema>, per-layer <Style> definitions,
 * and <ExtendedData><SchemaData> containing every merged attribute column.
 */
export function exportMergedLayersToKML(layers: GISLayer[], documentName: string): string {
  const merged = mergeVectorLayersForExport(layers);
  const esc = (s: unknown) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  // Shared merged <Schema> so QGIS, Global Mapper, and Google Earth see one unified attribute table
  const schemaFieldsXml = merged.columns
    .map((c) => `    <SimpleField type="${c.kmlType}" name="${esc(c.key)}"><displayName>${esc(c.key)}</displayName></SimpleField>`)
    .join('\n');
  const schemaXml =
    merged.columns.length > 0
      ? `  <Schema name="${esc(documentName)}" id="merged_schema">\n${schemaFieldsXml}\n  </Schema>`
      : '';

  // Group features by source layer while keeping per-layer styles intact
  const byLayer = new Map<
    string,
    {
      name: string;
      styleId: string;
      strokeColor: string;
      fillColor: string;
      fillOpacity: number;
      strokeWidth: number;
      items: MergedVectorFeature[];
    }
  >();

  let styleIdx = 0;
  for (const feat of merged.features) {
    let bucket = byLayer.get(feat.sourceLayerId);
    if (!bucket) {
      bucket = {
        name: feat.sourceLayerName,
        styleId: `style_layer_${++styleIdx}`,
        strokeColor: feat.strokeColor,
        fillColor: feat.fillColor,
        fillOpacity: feat.fillOpacity,
        strokeWidth: feat.strokeWidth,
        items: [],
      };
      byLayer.set(feat.sourceLayerId, bucket);
    }
    bucket.items.push(feat);
  }

  const stylesXml = Array.from(byLayer.values())
    .map((b) => {
      const lineCol = hexToKmlColor(b.strokeColor, 1);
      const fillCol = hexToKmlColor(b.fillColor, Math.max(0.18, b.fillOpacity));
      const iconCol = hexToKmlColor(b.fillColor || b.strokeColor, 1);
      return [
        `  <Style id="${b.styleId}">`,
        `    <IconStyle><color>${iconCol}</color><scale>1.0</scale></IconStyle>`,
        `    <LineStyle><color>${lineCol}</color><width>${Math.max(1, b.strokeWidth).toFixed(1)}</width></LineStyle>`,
        `    <PolyStyle><color>${fillCol}</color><outline>1</outline></PolyStyle>`,
        `  </Style>`,
      ].join('\n');
    })
    .join('\n');

  const buildPlacemark = (f: MergedVectorFeature, styleId: string): string => {
    const title = esc(
      f.properties.name ??
        f.properties.Name ??
        f.properties.parcel_id ??
        f.properties.label ??
        f.id
    );

    const tableRows = merged.columns
      .filter((c) => f.properties[c.key] !== null && f.properties[c.key] !== '')
      .map(
        (c) =>
          `<tr><td><b>${esc(c.key)}</b></td><td>${esc(f.properties[c.key])}</td></tr>`
      )
      .join('');
    const descXml = tableRows
      ? `<description><![CDATA[<table border="1" cellpadding="4" cellspacing="0">${tableRows}</table>]]></description>`
      : '';

    const simpleData = merged.columns
      .map((c) => {
        const val = f.properties[c.key];
        return `<SimpleData name="${esc(c.key)}">${val === null || val === undefined ? '' : esc(val)}</SimpleData>`;
      })
      .join('');
    const extXml = simpleData
      ? `<ExtendedData><SchemaData schemaUrl="#merged_schema">${simpleData}</SchemaData></ExtendedData>`
      : '';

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
      const rings = f.geometry.coordinates as LonLat[][];
      const outer = ensureClosedRing(rings[0] ?? []);
      const outerStr = outer.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
      const holesXml = rings
        .slice(1)
        .filter((r) => r.length >= 3)
        .map((r) => {
          const innerStr = ensureClosedRing(r)
            .map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`)
            .join(' ');
          return `<innerBoundaryIs><LinearRing><coordinates>${innerStr}</coordinates></LinearRing></innerBoundaryIs>`;
        })
        .join('');
      geomXml = `<Polygon><outerBoundaryIs><LinearRing><coordinates>${outerStr}</coordinates></LinearRing></outerBoundaryIs>${holesXml}</Polygon>`;
    }

    return `    <Placemark><name>${title}</name><styleUrl>#${styleId}</styleUrl>${descXml}${extXml}${geomXml}</Placemark>`;
  };

  const foldersXml = Array.from(byLayer.values())
    .map((b) => {
      const placemarks = b.items.map((f) => buildPlacemark(f, b.styleId)).join('\n');
      return `  <Folder><name>${esc(b.name)}</name>\n${placemarks}\n  </Folder>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${esc(documentName)}</name>
${schemaXml}
${stylesXml}
${foldersXml}
</Document>
</kml>`;
}

/** Package 1 or more vector layers (mixed geometries + merged attributes) into a single .kmz archive */
export async function exportMergedLayersToKMZBlob(
  layers: GISLayer[],
  documentName: string
): Promise<{
  blob: Blob;
  featureCount: number;
  fieldCount: number;
  layerCount: number;
  geometryTypes: GeometryType[];
}> {
  const merged = mergeVectorLayersForExport(layers);
  if (merged.features.length === 0) {
    throw new Error('No vector features found in the selected layers to export.');
  }
  const kml = exportMergedLayersToKML(layers, documentName);
  const zip = new JSZip();
  zip.file('doc.kml', kml);
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  return {
    blob,
    featureCount: merged.features.length,
    fieldCount: merged.columns.length,
    layerCount: merged.sourceLayerNames.length,
    geometryTypes: merged.geometryTypes,
  };
}

/** Export 1 or more vector layers (mixed geometries + merged attribute keys) into one GeoJSON FeatureCollection */
export function exportMergedLayersToGeoJSON(
  layers: GISLayer[],
  name: string,
  crs = 'EPSG:4326'
): {
  geojson: {
    type: 'FeatureCollection';
    name: string;
    crs: { type: 'name'; properties: { name: string } };
    features: Array<{
      type: 'Feature';
      id: string;
      geometry: GeoFeature['geometry'];
      properties: Record<string, AttrValue>;
    }>;
  };
  featureCount: number;
  fieldCount: number;
  layerCount: number;
  geometryTypes: GeometryType[];
} {
  const merged = mergeVectorLayersForExport(layers);
  return {
    geojson: {
      type: 'FeatureCollection',
      name,
      crs: { type: 'name', properties: { name: crs } },
      features: merged.features.map((f, idx) => ({
        type: 'Feature',
        id: merged.sourceLayerNames.length > 1 ? `${f.id}_${idx + 1}` : f.id,
        geometry: f.geometry,
        properties: f.properties,
      })),
    },
    featureCount: merged.features.length,
    fieldCount: merged.columns.length,
    layerCount: merged.sourceLayerNames.length,
    geometryTypes: merged.geometryTypes,
  };
}

/** Export 1 or more vector layers (mixed geometries + merged attribute columns) into one CSV/WKT file */
export function exportMergedLayersToCSVWKT(layers: GISLayer[]): {
  csv: string;
  featureCount: number;
  fieldCount: number;
  layerCount: number;
  geometryTypes: GeometryType[];
} {
  const merged = mergeVectorLayersForExport(layers);
  const colKeys = merged.columns.map((c) => c.key);
  const header = ['id', ...colKeys, 'wkt']
    .map((h) => `"${h.replace(/"/g, '""')}"`)
    .join(',');

  const toWkt = (geom: GeoFeature['geometry']): string => {
    if (geom.type === 'Point') {
      const [lon, lat] = geom.coordinates as LonLat;
      return `POINT (${lon.toFixed(6)} ${lat.toFixed(6)})`;
    }
    if (geom.type === 'LineString') {
      const pts = (geom.coordinates as LonLat[])
        .map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`)
        .join(', ');
      return `LINESTRING (${pts})`;
    }
    const rings = (geom.coordinates as LonLat[][])
      .filter((r) => r.length >= 3)
      .map(
        (r) =>
          `(${ensureClosedRing(r)
            .map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`)
            .join(', ')})`
      )
      .join(', ');
    return `POLYGON (${rings})`;
  };

  const rows = merged.features.map((f) => {
    const vals = [f.id, ...colKeys.map((k) => f.properties[k] ?? ''), toWkt(f.geometry)];
    return vals.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
  });

  return {
    csv: [header, ...rows].join('\n'),
    featureCount: merged.features.length,
    fieldCount: merged.columns.length,
    layerCount: merged.sourceLayerNames.length,
    geometryTypes: merged.geometryTypes,
  };
}
