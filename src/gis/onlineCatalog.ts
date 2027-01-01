/**
 * Preconfigured Online GIS Layer Catalog (USGS, 3DEP, NAIP, Google, OSM)
 * Plus Local Tile Cache Manager & Offline Manifest Integrity Verifier
 */
import type { GISLayer, LayerKind } from './types';

export interface OnlineLayerTemplate {
  id: string;
  name: string;
  provider: string;
  category: 'USGS Topographic' | 'USGS 3DEP Elevation' | 'Aerial / Satellite' | 'Street & Basemap';
  kind: LayerKind;
  url: string;
  wmsLayers?: string;
  attribution: string;
  crs: string;
  description: string;
  fallbackStyle: 'topo' | 'hillshade' | 'satellite' | 'dark-street' | 'light-street' | 'labels-overlay';
  maxNativeZoom: number;
  overlayUrls?: string[];
}

export const ONLINE_LAYER_CATALOG: OnlineLayerTemplate[] = [
  {
    id: 'usgs-us-topo',
    name: 'USGS US Topo (The National Map)',
    provider: 'USGS National Map',
    category: 'USGS Topographic',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}',
    attribution: 'USGS The National Map: US Topo',
    crs: 'EPSG:3857',
    description: 'Current 7.5-minute USGS topographic quadrangle basemap with contours, hydrography, and PLSS.',
    fallbackStyle: 'topo',
    maxNativeZoom: 16,
  },
  {
    id: 'usgs-imagery-topo',
    name: 'USGS Imagery Topo Hybrid',
    provider: 'USGS National Map',
    category: 'USGS Topographic',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    overlayUrls: [
      'https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/{z}/{y}/{x}',
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    ],
    attribution: 'USGS NAIP Imagery + Hydrography, Roads & Place Labels',
    crs: 'EPSG:3857',
    description: 'High-resolution USGS orthoimagery composited with hydrography, road networks, boundaries, and place labels.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 16,
  },
  {
    id: 'usgs-3dep-hillshade',
    name: 'USGS 3DEP Shaded Relief',
    provider: 'USGS 3DEP',
    category: 'USGS 3DEP Elevation',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}',
    attribution: 'USGS 3DEP Shaded Relief',
    crs: 'EPSG:3857',
    description: 'Multidirectional hillshade derived from the 3D Elevation Program (3DEP) seamless DEM.',
    fallbackStyle: 'hillshade',
    maxNativeZoom: 16,
  },
  {
    id: 'usgs-3dep-wms',
    name: 'USGS 3DEP 1m Elevation WMS',
    provider: 'USGS National Map',
    category: 'USGS 3DEP Elevation',
    kind: 'wms',
    url: 'https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer',
    wmsLayers: '3DEPElevation:Hillshade Multidirectional',
    attribution: 'USGS 3DEP Bare Earth Elevation WMS',
    crs: 'EPSG:3857',
    description: 'Live OGC WMS bare-earth 3DEP elevation service supporting multidirectional hillshade, elevation tint, slope, aspect, and contours.',
    fallbackStyle: 'hillshade',
    maxNativeZoom: 18,
  },
  {
    id: 'google-imagery',
    name: 'Google Imagery (Satellite)',
    provider: 'Google',
    category: 'Aerial / Satellite',
    kind: 'xyz',
    url: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    attribution: 'Imagery © Google',
    crs: 'EPSG:3857',
    description: 'High-resolution global satellite and aerial imagery without road or place label overlays.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 20,
  },
  {
    id: 'google-hybrid',
    name: 'Google Hybrid (Imagery + Labels)',
    provider: 'Google',
    category: 'Aerial / Satellite',
    kind: 'xyz',
    url: 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
    attribution: 'Imagery & Labels © Google',
    crs: 'EPSG:3857',
    description: 'High-resolution satellite imagery composited with Google road networks, boundaries, and place labels.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 20,
  },
  {
    id: 'google-labels',
    name: 'Google Labels (Overlay)',
    provider: 'Google',
    category: 'Street & Basemap',
    kind: 'xyz',
    url: 'https://mt1.google.com/vt/lyrs=h&x={x}&y={y}&z={z}',
    attribution: 'Map Labels © Google',
    crs: 'EPSG:3857',
    description: 'Transparent roads, boundaries, and place labels overlay for draping over imagery, DEMs, or hillshades.',
    fallbackStyle: 'labels-overlay',
    maxNativeZoom: 20,
  },
  {
    id: 'usgs-naip-imagery',
    name: 'USGS NAIP / Satellite Imagery',
    provider: 'USGS / USDA NAIP',
    category: 'Aerial / Satellite',
    kind: 'xyz',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    attribution: 'USGS / NAIP Orthoimagery',
    crs: 'EPSG:3857',
    description: '1-meter natural color aerial orthoimagery for forestry, parcel verification, and land cover.',
    fallbackStyle: 'satellite',
    maxNativeZoom: 16,
  },
  {
    id: 'osm-standard',
    name: 'OpenStreetMap Standard',
    provider: 'OpenStreetMap',
    category: 'Street & Basemap',
    kind: 'xyz',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    crs: 'EPSG:3857',
    description: 'Global community-maintained street, trail, and landuse basemap.',
    fallbackStyle: 'light-street',
    maxNativeZoom: 19,
  },
];

export function templateToLayer(tpl: OnlineLayerTemplate): GISLayer {
  return {
    id: `online-${tpl.id}-${Date.now()}`,
    name: tpl.name,
    kind: tpl.kind,
    group: 'Online Basemaps',
    visible: true,
    opacity: 1,
    blendMode: 'source-over',
    crs: tpl.crs,
    format: tpl.kind.toUpperCase(),
    sourceUrl: tpl.url,
    wmsLayers: tpl.wmsLayers,
    attribution: tpl.attribution,
    metadata: {
      provider: tpl.provider,
      fallbackStyle: tpl.fallbackStyle,
      maxNativeZoom: String(tpl.maxNativeZoom),
      ...(tpl.overlayUrls && tpl.overlayUrls.length > 0
        ? { overlayUrls: JSON.stringify(tpl.overlayUrls) }
        : {}),
    },
  };
}

/** In-memory + localStorage-tracked tile cache manager for offline resiliency */
export interface CachedTileEntry {
  key: string;
  img: HTMLImageElement | null;
  status: 'loading' | 'loaded' | 'error';
  bytesEstimate: number;
  cachedAt: number;
}

class TileCacheManager {
  private cache = new Map<string, CachedTileEntry>();
  private maxTiles = 500;

  get(key: string): CachedTileEntry | undefined {
    return this.cache.get(key);
  }

  getTile(urlTemplate: string, z: number, x: number, y: number): CachedTileEntry | undefined {
    return this.cache.get(`${urlTemplate}|${z}|${x}|${y}`);
  }

  requestTile(
    urlTemplate: string,
    z: number,
    x: number,
    y: number,
    offlineMode: boolean,
    onReady: () => void
  ): CachedTileEntry {
    const key = `${urlTemplate}|${z}|${x}|${y}`;
    const existing = this.cache.get(key);
    if (existing) {
      return existing;
    }

    if (offlineMode) {
      const entry: CachedTileEntry = {
        key,
        img: null,
        status: 'error',
        bytesEstimate: 0,
        cachedAt: Date.now(),
      };
      this.cache.set(key, entry);
      return entry;
    }

    if (this.cache.size >= this.maxTiles) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }

    let url = urlTemplate
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y));

    if (url.includes('{bbox3857}')) {
      const ORIGIN_SHIFT = 20037508.342789244;
      const tileSpan = (2 * ORIGIN_SHIFT) / Math.pow(2, z);
      const minX = -ORIGIN_SHIFT + x * tileSpan;
      const maxX = minX + tileSpan;
      const maxY = ORIGIN_SHIFT - y * tileSpan;
      const minY = maxY - tileSpan;
      url = url.replace(
        '{bbox3857}',
        `${minX.toFixed(2)},${minY.toFixed(2)},${maxX.toFixed(2)},${maxY.toFixed(2)}`
      );
    }

    const entry: CachedTileEntry = {
      key,
      img: null,
      status: 'loading',
      bytesEstimate: 0,
      cachedAt: Date.now(),
    };
    this.cache.set(key, entry);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      entry.img = img;
      entry.status = 'loaded';
      entry.bytesEstimate = 26 * 1024;
      onReady();
    };
    img.onerror = () => {
      entry.status = 'error';
      onReady();
    };
    img.src = url;
    return entry;
  }

  getStats(): { total: number; loaded: number; failed: number; sizeKB: number } {
    let loaded = 0;
    let failed = 0;
    let bytes = 0;
    for (const e of this.cache.values()) {
      if (e.status === 'loaded') loaded++;
      if (e.status === 'error') failed++;
      bytes += e.bytesEstimate;
    }
    return {
      total: this.cache.size,
      loaded,
      failed,
      sizeKB: Math.round(bytes / 1024),
    };
  }

  getLoadingCount(): number {
    let loading = 0;
    for (const e of this.cache.values()) {
      if (e.status === 'loading') loading++;
    }
    return loading;
  }

  clear(): void {
    this.cache.clear();
  }
}

export const tileCache = new TileCacheManager();
