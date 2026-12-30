/**
 * Polygon Crop Masking & Geometry Clipping Utilities for Terrain Analysis
 *
 * Used by both Multi-DEM Terrain Comparison and USGS 3DEP Contour Generation
 * to restrict computation strictly inside a user-selected or drawn polygon boundary
 * (supporting multi-polygon layers and polygon interior holes).
 */

import type { BBox, CropPolygonMask, GeoFeature, GISLayer, LonLat } from './types';

/** Compute tight WGS84 bounding box covering all polygon rings */
export function computeCropMaskBBox(polygons: LonLat[][][]): BBox | null {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let found = false;

  for (const poly of polygons) {
    for (const ring of poly) {
      for (const pt of ring) {
        if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
        if (pt[0] < minLon) minLon = pt[0];
        if (pt[0] > maxLon) maxLon = pt[0];
        if (pt[1] < minLat) minLat = pt[1];
        if (pt[1] > maxLat) maxLat = pt[1];
        found = true;
      }
    }
  }

  if (!found || maxLon <= minLon || maxLat <= minLat) return null;
  return { minLon, minLat, maxLon, maxLat };
}

/** Ray-casting point-in-ring test (horizontal ray to +infinity) */
export function pointInRing(lon: number, lat: number, ring: LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** True iff point lies inside outer ring (rings[0]) and outside all hole rings (rings[1..]) */
export function pointInPolygonRings(lon: number, lat: number, rings: LonLat[][]): boolean {
  if (!rings.length || rings[0].length < 3) return false;
  if (!pointInRing(lon, lat, rings[0])) return false;
  for (let h = 1; h < rings.length; h++) {
    if (rings[h].length >= 3 && pointInRing(lon, lat, rings[h])) {
      return false;
    }
  }
  return true;
}

/** True iff (lon, lat) lies inside any polygon of the CropPolygonMask */
export function pointInCropMask(lon: number, lat: number, mask: CropPolygonMask): boolean {
  const { bbox } = mask;
  if (lon < bbox.minLon || lon > bbox.maxLon || lat < bbox.minLat || lat > bbox.maxLat) {
    return false;
  }
  for (const poly of mask.polygons) {
    if (pointInPolygonRings(lon, lat, poly)) return true;
  }
  return false;
}

/**
 * Exact parametric line-segment intersection against all edges of a CropPolygonMask.
 * Returns 0..N clipped sub-segments that lie strictly inside the polygon crop boundary,
 * ensuring contour lines terminate cleanly right on the polygon edge.
 */
export function clipSegmentToCropMask(
  p1: LonLat,
  p2: LonLat,
  mask: CropPolygonMask
): Array<[LonLat, LonLat]> {
  const { bbox } = mask;
  // Fast bounding-box rejection
  if (
    Math.max(p1[0], p2[0]) < bbox.minLon ||
    Math.min(p1[0], p2[0]) > bbox.maxLon ||
    Math.max(p1[1], p2[1]) < bbox.minLat ||
    Math.min(p1[1], p2[1]) > bbox.maxLat
  ) {
    return [];
  }

  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const ts: number[] = [0, 1];

  // Collect all parametric intersection points t in (0, 1) with every polygon ring edge
  for (const poly of mask.polygons) {
    for (const ring of poly) {
      if (ring.length < 2) continue;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const ex = b[0] - a[0];
        const ey = b[1] - a[1];
        const denom = dx * ey - dy * ex;
        if (Math.abs(denom) < 1e-14) continue;
        const qx = a[0] - p1[0];
        const qy = a[1] - p1[1];
        const t = (qx * ey - qy * ex) / denom;
        const u = (qx * dy - qy * dx) / denom;
        if (t > 1e-7 && t < 1 - 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
          ts.push(t);
        }
      }
    }
  }

  ts.sort((a, b) => a - b);

  const out: Array<[LonLat, LonLat]> = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t1 - t0 < 1e-6) continue;
    const tm = (t0 + t1) * 0.5;
    const mx = p1[0] + dx * tm;
    const my = p1[1] + dy * tm;
    if (pointInCropMask(mx, my, mask)) {
      out.push([
        [p1[0] + dx * t0, p1[1] + dy * t0],
        [p1[0] + dx * t1, p1[1] + dy * t1],
      ]);
    }
  }
  return out;
}

function getFeatureDisplayName(feat: GeoFeature, fallbackIdx: number): string {
  const candidates = ['name', 'Name', 'NAME', 'label', 'title', 'id', 'ID', 'parcel_id', 'PIN'];
  for (const key of candidates) {
    const v = feat.properties[key];
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  return `Polygon ${fallbackIdx + 1}`;
}

/**
 * Discover all available polygon crop boundaries from the project's vector layers
 * and current map feature selection.
 */
export function extractCropMaskOptions(
  layers: GISLayer[],
  selectedFeatureIds?: Set<string>
): CropPolygonMask[] {
  const options: CropPolygonMask[] = [];

  // 1. Currently selected polygon features (if any)
  if (selectedFeatureIds && selectedFeatureIds.size > 0) {
    const selectedPolys: LonLat[][][] = [];
    let firstSelectedName = '';
    let firstLayerId: string | undefined;
    let firstFeatId: string | undefined;
    for (const l of layers) {
      if (l.kind !== 'vector' || !l.features) continue;
      for (let i = 0; i < l.features.length; i++) {
        const f = l.features[i];
        if (f.geometry.type === 'Polygon' && selectedFeatureIds.has(f.id)) {
          selectedPolys.push(f.geometry.coordinates as LonLat[][]);
          if (!firstSelectedName) {
            firstSelectedName = getFeatureDisplayName(f, i);
            firstLayerId = l.id;
            firstFeatId = f.id;
          }
        }
      }
    }
    const selBBox = computeCropMaskBBox(selectedPolys);
    if (selectedPolys.length > 0 && selBBox) {
      options.push({
        id: 'selected-polygons',
        label:
          selectedPolys.length === 1
            ? `Selected Polygon: ${firstSelectedName}`
            : `Selected Polygons (${selectedPolys.length} features)`,
        polygons: selectedPolys,
        bbox: selBBox,
        layerId: firstLayerId,
        featureId: selectedPolys.length === 1 ? firstFeatId : undefined,
      });
    }
  }

  // 2. Every vector layer containing Polygon features
  for (const layer of layers) {
    if (layer.kind !== 'vector' || !layer.features || layer.features.length === 0) continue;
    const polyFeatures = layer.features.filter((f) => f.geometry.type === 'Polygon');
    if (polyFeatures.length === 0) continue;

    const allPolys = polyFeatures.map((f) => f.geometry.coordinates as LonLat[][]);
    const layerBBox = computeCropMaskBBox(allPolys);
    if (layerBBox) {
      options.push({
        id: `layer:${layer.id}`,
        label:
          polyFeatures.length === 1
            ? `${layer.name} (${getFeatureDisplayName(polyFeatures[0], 0)})`
            : `All Polygons in "${layer.name}" (${polyFeatures.length})`,
        polygons: allPolys,
        bbox: layerBBox,
        layerId: layer.id,
        featureId: polyFeatures.length === 1 ? polyFeatures[0].id : undefined,
      });
    }

    // Individual polygon features when layer has >1 polygons (cap at 50 for clean dropdowns)
    if (polyFeatures.length > 1) {
      const cap = Math.min(polyFeatures.length, 50);
      for (let i = 0; i < cap; i++) {
        const f = polyFeatures[i];
        const rings = f.geometry.coordinates as LonLat[][];
        const fBBox = computeCropMaskBBox([rings]);
        if (!fBBox) continue;
        options.push({
          id: `feature:${layer.id}:${f.id}`,
          label: `↳ ${getFeatureDisplayName(f, i)} (${layer.name})`,
          polygons: [rings],
          bbox: fBBox,
          layerId: layer.id,
          featureId: f.id,
        });
      }
    }
  }

  return options;
}
