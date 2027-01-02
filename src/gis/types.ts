/**
 * Core Domain Types for TopoPress GIS
 * Strictly separated from React UI state so geospatial workers / native adapters
 * (GDAL/OGR, PROJ, Turf, MBTiles) can share contracts cleanly.
 */

export type LonLat = [number, number]; // [longitude, latitude] in EPSG:4326

export interface BBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export type GeometryType = 'Point' | 'LineString' | 'Polygon';

export interface GeoGeometry {
  type: GeometryType;
  coordinates: LonLat | LonLat[] | LonLat[][];
}

export interface GeoFeature {
  id: string;
  geometry: GeoGeometry;
  properties: Record<string, string | number | boolean | null>;
}

export type BlendMode =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten';

export type SymbologyMode = 'single' | 'categorized' | 'graduated';

export interface SymbologyRule {
  id: string;
  label: string;
  value?: string;
  min?: number;
  max?: number;
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
  dash?: number[];
}

export interface VectorSymbology {
  mode: SymbologyMode;
  field?: string;
  strokeColor: string;
  fillColor: string;
  fillOpacity: number;
  strokeWidth: number;
  pointRadius: number;
  lineDash?: number[];
  labelField?: string;
  showLabels?: boolean;
  rules: SymbologyRule[];
}

export type TerrainShaderMode = 'hypsometric' | 'hillshade' | 'slope' | 'aspect' | 'elevation-band';

export interface RasterShaderConfig {
  mode: TerrainShaderMode;
  azimuth: number; // degrees 0-360
  altitude: number; // degrees 0-90
  zFactor: number;
  minElevationM: number;
  maxElevationM: number;
  contourOverlay: boolean;
}

export interface ElevationGridData {
  cols: number;
  rows: number;
  /** Geographic WGS84 extent for placement on the 2D/3D map */
  bbox: BBox;
  /** Optional native projected extent (e.g. UTM or State Plane meters/feet) for exact native comparison/export */
  nativeBounds?: { minX: number; minY: number; maxX: number; maxY: number };
  nativeCrs?: string;
  /** Row-major (row 0 = north/top, col 0 = west/left) elevations in METERS; NaN = NoData */
  values: Float32Array;
  minM: number;
  maxM: number;
  noDataValue?: number;
  source: string;
  originalVerticalUnit?: 'm' | 'ft';
  /** True when bounds came directly from georeferenced file/CRS metadata */
  georeferenced?: boolean;
}

export interface GeoreferencedImageData {
  imageUrl: string;
  image: HTMLImageElement;
  width: number;
  height: number;
  bbox: BBox;
  /** Four outer corners in WGS84 [lon, lat]: [topLeft, topRight, bottomRight, bottomLeft] */
  corners: [LonLat, LonLat, LonLat, LonLat];
  hasRotation: boolean;
  worldFile?: {
    A: number;
    D: number;
    B: number;
    E: number;
    C: number;
    F: number;
    fileName: string;
  };
  georeferenced: boolean;
  sourceFileName: string;
}

export interface MBTilesLayerInfo {
  archiveId: string;
  fileName: string;
  format: string;
  scheme: 'tms' | 'xyz';
  minZoom: number;
  maxZoom: number;
  availableZooms: number[];
  tileCount: number;
  bounds: BBox;
}

export type LayerKind = 'vector' | 'raster' | 'xyz' | 'wms' | 'wmts';

export interface GISLayer {
  id: string;
  name: string;
  kind: LayerKind;
  group: string;
  visible: boolean;
  opacity: number; // 0..1
  blendMode: BlendMode;
  crs: string; // e.g. 'EPSG:4326', 'EPSG:3857', 'EPSG:26917'
  format: string; // e.g. 'GeoJSON', 'USGS 3DEP DEM', 'XYZ Tiles', 'MBTiles', 'JPG + JGW'
  sourceUrl?: string;
  wmsLayers?: string;
  attribution?: string;
  geometryType?: GeometryType;
  features?: GeoFeature[];
  symbology?: VectorSymbology;
  rasterShader?: RasterShaderConfig;
  elevationGrid?: ElevationGridData;
  georeferencedImage?: GeoreferencedImageData;
  mbtiles?: MBTilesLayerInfo;
  bounds?: BBox;
  /** Optional non-destructive polygon crop boundary rendered live in 2D/3D views and exports */
  cropMask?: CropPolygonMask;
  /** When true, cuts out the inside of cropMask (inverted cutout) instead of keeping the inside */
  cropInvert?: boolean;
  metadata?: Record<string, string>;
  locked?: boolean;
}

export interface CRSDefinition {
  code: string;
  name: string;
  category: 'Geographic' | 'Projected' | 'State Plane' | 'UTM' | 'Custom';
  units: 'degrees' | 'meters' | 'feet';
  proj4: string;
  wkt: string;
  areaOfUse: string;
}

export type MapTool =
  | 'pan'
  | 'select'
  | 'identify'
  | 'draw-point'
  | 'draw-line'
  | 'draw-polygon'
  | 'draw-rectangle'
  | 'edit-vertex'
  | 'add-vertex'
  | 'delete-vertex'
  | 'split-line'
  | 'measure-distance'
  | 'measure-area'
  | 'elevation-profile'
  | 'contour-bbox';

export type ViewportMode = '2d' | 'split' | '3d';

export type UnitsSystem = 'metric' | 'imperial';

export interface Bookmark {
  id: string;
  name: string;
  center: LonLat;
  zoom: number;
  pitch3D: number;
  heading3D: number;
  description: string;
}

export interface KeyboardShortcut {
  id: string;
  action: string;
  category: string;
  keys: string; // e.g. 'Ctrl+Z', 'V', 'Ctrl+Shift+P'
}

export interface AppSettings {
  theme: 'dark' | 'light';
  defaultCrs: string;
  units: UnitsSystem;
  autosaveMinutes: number;
  cacheDirectory: string;
  offlineMode: boolean;
  snapEnabled: boolean;
  snapTolerancePx: number;
  showGraticule: boolean;
  showScaleBar: boolean;
  showNorthArrow: boolean;
  toolbars: {
    project: boolean;
    navigation: boolean;
    editing: boolean;
    analysis: boolean;
  };
  docks: {
    leftLayers: boolean;
    rightInspector: boolean;
    bottomAttributes: boolean;
    leftLayersWidth: number;
    rightInspectorWidth: number;
  };
  shortcuts: KeyboardShortcut[];
}

export interface CropPolygonMask {
  id: string;
  label: string;
  /** Array of polygons; each polygon is [outerRing, ...holeRings] in WGS84 [lon, lat] */
  polygons: LonLat[][][];
  bbox: BBox;
  layerId?: string;
  featureId?: string;
}

export interface ContourProgress {
  /** 0..100 overall progress percentage */
  percent: number;
  /** Short stage description (e.g. 'Querying USGS 3DEP 1m DEM...', 'Extracting contours...') */
  stage: string;
  /** Optional live counter detail (e.g. '448 / 1,050 levels · 142,800 verts') */
  detail?: string;
}

export interface ContourRequest {
  bbox: BBox;
  intervalValue: number;
  intervalUnit: 'm' | 'ft';
  indexEvery: number;
  smooth: boolean;
  useLive3DEP: boolean;
  layerName: string;
  minorColor: string;
  indexColor: string;
  cropPolygon?: CropPolygonMask | null;
  /** Optional loaded elevation grid (imported DEM, Terrain Comparison, or Raster Calculator output) */
  sourceGrid?: ElevationGridData | null;
  /** Human-readable name for the source elevation grid */
  sourceLabel?: string;
  /** Optional custom DEM grid spacing in ground units (m or ft) for contour extraction */
  gridResolutionValue?: number | null;
  gridResolutionUnit?: 'm' | 'ft';
  /** Optional DEM surface pre-smoothing before Marching Squares ('none' | 'light' | 'medium') */
  demSmoothing?: 'none' | 'light' | 'medium';
  /** Optional DEM resampling interpolation ('cubic' | 'bilinear' | 'nearest') */
  demInterpolation?: 'cubic' | 'bilinear' | 'nearest';
  /** Global Mapper-style contour simplification slider (0 = exact/off .. 100 = max vertex reduction) */
  simplification?: number;
  /** Clamp local simplification tolerance on steep slopes/highwalls so adjacent contours never cross (default true) */
  preventSimplificationCrossings?: boolean;
  /** Optional minimum perimeter length for closed contour rings (shorter rings are discarded) */
  discardShortClosedLength?: number;
  /** Unit for discardShortClosedLength ('m' | 'ft', defaults to intervalUnit) */
  discardShortClosedUnit?: 'm' | 'ft';
  /** Live progress callback for ContourModal loading bar */
  onProgress?: (progress: ContourProgress) => void;
  /** Optional AbortSignal to cancel long high-density contour runs cleanly */
  signal?: AbortSignal;
}

export interface ProfileSample {
  distanceM: number;
  lon: number;
  lat: number;
  elevationM: number;
}

export interface ProfilePoint {
  id: string;
  name: string;
  distanceM: number;
  elevationM: number;
  lon: number;
  lat: number;
}

export interface PrintLayoutConfig {
  title: string;
  subtitle: string;
  author: string;
  paperSize: 'Letter' | 'Legal' | 'Tabloid' | 'A4' | 'A3' | 'A2' | 'A1' | 'Custom';
  customWidthMm: number;
  customHeightMm: number;
  orientation: 'landscape' | 'portrait';
  scaleDenominator: number;
  dpi: number;
  showTitleBlock: boolean;
  showGraticule: boolean;
  showScaleBar: boolean;
  showNorthArrow: boolean;
  showLegend: boolean;
  visibleLayerIds: string[];
}

export interface WebProjectManifest {
  schemaVersion: '1.0';
  app: 'TopoPress GIS';
  exportedAt: string;
  projectName: string;
  crs: string;
  center: LonLat;
  zoom: number;
  bounds: BBox;
  basemap: {
    id: string;
    name: string;
    url: string;
    attribution: string;
  };
  layers: Array<{
    id: string;
    name: string;
    kind: LayerKind;
    visible: boolean;
    opacity: number;
    geometryType?: GeometryType;
    symbology?: VectorSymbology;
    geojsonUrl?: string;
    inlineGeoJSON?: {
      type: 'FeatureCollection';
      features: Array<{
        type: 'Feature';
        id: string;
        geometry: GeoGeometry;
        properties: Record<string, string | number | boolean | null>;
      }>;
    };
  }>;
}

export interface GeospatialEngineAdapter {
  id: string;
  name: string;
  capabilities: string[];
  mode: 'built-in-js' | 'wasm-ready' | 'native-ipc';
  status: string;
}
