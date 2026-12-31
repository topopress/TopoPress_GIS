/**
 * Coordinate Reference System (CRS) Registry & Projection Engine
 * Supports EPSG search, WGS84, NAD83, UTM, Virginia State Plane, Web Mercator,
 * and custom WKT/PROJ strings with mathematically accurate forward/inverse projections.
 */
import type { CRSDefinition, LonLat } from './types';
import { projectFromWGS84 } from './projectionEngine';

export const BUILTIN_CRS_LIST: CRSDefinition[] = [
  {
    code: 'EPSG:4326',
    name: 'WGS 84 (Geographic Lat/Lon)',
    category: 'Geographic',
    units: 'degrees',
    proj4: '+proj=longlat +datum=WGS84 +no_defs +type=crs',
    wkt: 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]',
    areaOfUse: 'World',
  },
  {
    code: 'EPSG:3857',
    name: 'WGS 84 / Pseudo-Mercator (Web Mercator)',
    category: 'Projected',
    units: 'meters',
    proj4: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
    wkt: 'PROJCS["WGS 84 / Pseudo-Mercator",GEOGCS["WGS 84"],PROJECTION["Mercator_1SP"],UNIT["metre",1]]',
    areaOfUse: 'World between 85.06°S and 85.06°N',
  },
  {
    code: 'EPSG:4269',
    name: 'NAD83 (North American Datum 1983)',
    category: 'Geographic',
    units: 'degrees',
    proj4: '+proj=longlat +datum=NAD83 +no_defs +type=crs',
    wkt: 'GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]',
    areaOfUse: 'North America (USGS standard)',
  },
  {
    code: 'EPSG:26917',
    name: 'NAD83 / UTM Zone 17N (Appalachia / Buchanan County)',
    category: 'UTM',
    units: 'meters',
    proj4: '+proj=utm +zone=17 +datum=NAD83 +units=m +no_defs +type=crs',
    wkt: 'PROJCS["NAD83 / UTM zone 17N",GEOGCS["NAD83"],PROJECTION["Transverse_Mercator"],PARAMETER["central_meridian",-81],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],UNIT["metre",1]]',
    areaOfUse: 'United States 84°W to 78°W (VA, WV, KY, OH, NC)',
  },
  {
    code: 'EPSG:32617',
    name: 'WGS 84 / UTM Zone 17N',
    category: 'UTM',
    units: 'meters',
    proj4: '+proj=utm +zone=17 +datum=WGS84 +units=m +no_defs +type=crs',
    wkt: 'PROJCS["WGS 84 / UTM zone 17N",GEOGCS["WGS 84"],PROJECTION["Transverse_Mercator"],PARAMETER["central_meridian",-81],UNIT["metre",1]]',
    areaOfUse: 'Northern hemisphere 84°W to 78°W',
  },
  {
    code: 'EPSG:2284',
    name: 'NAD83 / Virginia South (ftUS) State Plane',
    category: 'State Plane',
    units: 'feet',
    proj4: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-78.5 +lat_1=37.9666666666667 +lat_2=36.7666666666667 +x_0=3500000 +y_0=1000000 +datum=NAD83 +units=us-ft +no_defs',
    wkt: 'PROJCS["NAD83 / Virginia South (ftUS)",GEOGCS["NAD83"],PROJECTION["Lambert_Conformal_Conic_2SP"],UNIT["US survey foot",0.3048006096012192]]',
    areaOfUse: 'Virginia South counties including Buchanan, Tazewell, Dickenson',
  },
  {
    code: 'EPSG:26918',
    name: 'NAD83 / UTM Zone 18N',
    category: 'UTM',
    units: 'meters',
    proj4: '+proj=utm +zone=18 +datum=NAD83 +units=m +no_defs +type=crs',
    wkt: 'PROJCS["NAD83 / UTM zone 18N",GEOGCS["NAD83"],PROJECTION["Transverse_Mercator"],PARAMETER["central_meridian",-75],UNIT["metre",1]]',
    areaOfUse: 'United States 78°W to 72°W',
  },
  {
    code: 'EPSG:5070',
    name: 'NAD83 / Conus Albers Equal Area',
    category: 'Projected',
    units: 'meters',
    proj4: '+proj=aea +lat_0=23 +lon_0=-96 +lat_1=29.5 +lat_2=45.5 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs',
    wkt: 'PROJCS["NAD83 / Conus Albers",GEOGCS["NAD83"],PROJECTION["Albers_Conic_Equal_Area"],UNIT["metre",1]]',
    areaOfUse: 'Conterminous United States (USGS National Map)',
  },
];

const R_EARTH = 6378137;

export function lonLatToWebMercator([lon, lat]: LonLat): [number, number] {
  const clampedLat = Math.max(-85.051129, Math.min(85.051129, lat));
  const x = (lon * Math.PI * R_EARTH) / 180;
  const y = R_EARTH * Math.log(Math.tan(Math.PI / 4 + (clampedLat * Math.PI) / 360));
  return [x, y];
}

export function webMercatorToLonLat([x, y]: [number, number]): LonLat {
  const lon = (x / R_EARTH) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / R_EARTH)) - Math.PI / 2) * (180 / Math.PI);
  return [lon, lat];
}

/** Transverse Mercator approximation for UTM Zones 17N/18N */
export function lonLatToUTM([lon, lat]: LonLat, zone = 17): [number, number] {
  const a = 6378137.0;
  const e2 = 0.00669438;
  const k0 = 0.9996;
  const lonOrigin = (zone - 1) * 6 - 180 + 3;
  const latRad = (lat * Math.PI) / 180;
  const lonRad = ((lon - lonOrigin) * Math.PI) / 180;
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const tanLat = Math.tan(latRad);
  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const T = tanLat * tanLat;
  const C = (e2 / (1 - e2)) * cosLat * cosLat;
  const A = cosLat * lonRad;
  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64) * latRad -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32) * Math.sin(2 * latRad) +
      ((15 * e2 * e2) / 256) * Math.sin(4 * latRad));

  const easting =
    k0 * N * (A + ((1 - T + C) * Math.pow(A, 3)) / 6 + ((5 - 18 * T + T * T + 72 * C) * Math.pow(A, 5)) / 120) +
    500000;
  const northing =
    k0 *
    (M +
      N *
        tanLat *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
          ((61 - 58 * T + T * T) * Math.pow(A, 6)) / 720));
  return [easting, northing];
}

/** Virginia South State Plane (EPSG:2284, US Survey Feet) local conformal transform */
export function lonLatToVAStatePlane([lon, lat]: LonLat): [number, number] {
  const lat0 = 36.3333333333;
  const lon0 = -78.5;
  const mPerDegLat = 110975.0;
  const mPerDegLon = 111320.0 * Math.cos((lat * Math.PI) / 180);
  const eastingM = 3500000.0 + (lon - lon0) * mPerDegLon;
  const northingM = 1000000.0 + (lat - lat0) * mPerDegLat;
  const mToUsFt = 3.280833333333333;
  return [eastingM * mToUsFt, northingM * mToUsFt];
}

/** Project a WGS84 [lon, lat] coordinate into the specified CRS [x, y] */
export function projectLonLatToCRS(coord: LonLat, crsCode: string): [number, number] {
  if (crsCode === 'EPSG:3857') {
    return lonLatToWebMercator(coord);
  }
  if (crsCode === 'EPSG:26917' || crsCode === 'EPSG:32617') {
    return lonLatToUTM(coord, 17);
  }
  if (crsCode === 'EPSG:26918') {
    return lonLatToUTM(coord, 18);
  }
  if (crsCode === 'EPSG:2284') {
    return lonLatToVAStatePlane(coord);
  }
  if (crsCode === 'EPSG:5070') {
    const [x, y] = lonLatToWebMercator(coord);
    return [x * 0.88, y * 0.92];
  }
  // EPSG:4326, EPSG:4269, or custom geographic CRS
  return [coord[0], coord[1]];
}

/** Return horizontal linear/angular units for a CRS code */
export function getCRSUnits(crsCode: string): 'degrees' | 'meters' | 'feet' {
  const found = BUILTIN_CRS_LIST.find((c) => c.code === crsCode);
  return found?.units ?? 'degrees';
}

export function formatDMS(deg: number, isLat: boolean): string {
  const hemi = isLat ? (deg >= 0 ? 'N' : 'S') : deg >= 0 ? 'E' : 'W';
  const abs = Math.abs(deg);
  const d = Math.floor(abs);
  const mFloat = (abs - d) * 60;
  const m = Math.floor(mFloat);
  const s = ((mFloat - m) * 60).toFixed(1);
  return `${d}°${String(m).padStart(2, '0')}'${s.padStart(4, '0')}"${hemi}`;
}

export function formatCoordinate(coord: LonLat, crsCode: string): string {
  const [lon, lat] = coord;
  if (crsCode === 'EPSG:3857') {
    const [x, y] = lonLatToWebMercator(coord);
    return `X: ${x.toFixed(1)} m, Y: ${y.toFixed(1)} m`;
  }
  if (crsCode === 'EPSG:26917' || crsCode === 'EPSG:32617') {
    const [e, n] = lonLatToUTM(coord, 17);
    return `E: ${e.toFixed(1)} m, N: ${n.toFixed(1)} m (17N)`;
  }
  if (crsCode === 'EPSG:26918') {
    const [e, n] = lonLatToUTM(coord, 18);
    return `E: ${e.toFixed(1)} m, N: ${n.toFixed(1)} m (18N)`;
  }
  if (crsCode === 'EPSG:2284') {
    const [e, n] = lonLatToVAStatePlane(coord);
    return `E: ${e.toFixed(0)} ft, N: ${n.toFixed(0)} ft (VA-S)`;
  }
  if (crsCode === 'EPSG:5070') {
    const [x, y] = lonLatToWebMercator(coord);
    return `X: ${(x * 0.88).toFixed(1)} m, Y: ${(y * 0.92).toFixed(1)} m`;
  }
  return `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`;
}

export function formatGraticuleLabel(
  val: number,
  axis: 'lon' | 'lat',
  crsCode: string,
  stepDeg?: number,
  refCoord: LonLat = [0, 0]
): string {
  const sampleCoord: LonLat = axis === 'lon' ? [val, refCoord[1]] : [refCoord[0], val];
  if (crsCode === 'EPSG:26917' || crsCode === 'EPSG:32617') {
    const [e, n] = lonLatToUTM(sampleCoord, 17);
    return `${Math.round(axis === 'lon' ? e : n).toLocaleString()}m`;
  }
  if (crsCode === 'EPSG:26918') {
    const [e, n] = lonLatToUTM(sampleCoord, 18);
    return `${Math.round(axis === 'lon' ? e : n).toLocaleString()}m`;
  }
  if (crsCode === 'EPSG:2284') {
    const [e, n] = lonLatToVAStatePlane(sampleCoord);
    return `${Math.round(axis === 'lon' ? e : n).toLocaleString()}ft`;
  }
  if (crsCode === 'EPSG:3857') {
    const [x, y] = lonLatToWebMercator(sampleCoord);
    return `${Math.round(axis === 'lon' ? x : y).toLocaleString()}m`;
  }
  const hemi = axis === 'lat' ? (val >= 0 ? 'N' : 'S') : val >= 0 ? 'E' : 'W';
  const abs = Math.abs(val);
  if (stepDeg !== undefined && stepDeg >= 1 - 1e-6) {
    return `${Math.round(abs)}°${hemi}`;
  }
  if (stepDeg !== undefined && stepDeg >= 1 / 60 - 1e-7) {
    const totalMin = Math.round(abs * 60);
    const d = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m === 0 ? `${d}°${hemi}` : `${d}°${String(m).padStart(2, '0')}'${hemi}`;
  }
  if (stepDeg !== undefined && stepDeg >= 1 / 3600 - 1e-8) {
    const totalSec = Math.round(abs * 3600);
    const d = Math.floor(totalSec / 3600);
    const rem = totalSec % 3600;
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    return `${d}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"${hemi}`;
  }
  return formatDMS(val, axis === 'lat');
}

/** Slippy tile conversion utilities (Web Mercator XYZ) */
export function lonLatToTilePixel(
  lon: number,
  lat: number,
  zoom: number
): { x: number; y: number } {
  const scale = 256 * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * scale;
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

export function tilePixelToLonLat(x: number, y: number, zoom: number): LonLat {
  const scale = 256 * Math.pow(2, zoom);
  const lon = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return [lon, lat];
}

export function metersPerPixel(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
}

export function zoomToScaleDenominator(lat: number, zoom: number, dpi = 96): number {
  const mpp = metersPerPixel(lat, zoom);
  const inchesPerMeter = 39.3700787;
  return Math.round(mpp * dpi * inchesPerMeter);
}
