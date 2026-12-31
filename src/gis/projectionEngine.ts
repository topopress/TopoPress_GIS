/**
 * TopoPress GIS — Survey-Grade Projection Engine (powered by proj4)
 *
 * Provides exact ellipsoidal forward/inverse coordinate transformations for:
 * - Built-in EPSG registry (WGS84, NAD83, NAD83(2011), Web Mercator, Conus Albers,
 *   all 120 UTM zones North/South, and major US State Plane zones in ftUS / ft / m)
 * - Direct GeoTIFF GeoKey projection synthesis (LCC 2SP/1SP, Transverse Mercator,
 *   Albers Equal Area, Mercator, Polar Stereographic, Sinusoidal, etc. — even for
 *   ProjectedCSTypeGeoKey = 32767 user-defined GeoTIFFs!)
 * - Direct ESRI / OGC WKT (.prj) and PROJ4 string parsing via proj4
 */
import proj4 from 'proj4';
import type { CRSDefinition, LonLat } from './types';

export const FT_TO_M = 0.3048;
export const US_FT_TO_M = 1200 / 3937; // 0.3048006096012192

export interface ResolvedProjection {
  code: string;
  def: string;
  label: string;
  units: 'degrees' | 'meters' | 'feet';
  source?: string;
}

export interface CRSPickerOption {
  code: string;
  label: string;
  group: string;
  units: 'degrees' | 'meters' | 'feet';
}

interface EpsgCatalogEntry {
  name: string;
  group: string;
  units: 'degrees' | 'meters' | 'feet';
  def: string;
}

/**
 * Authoritative PROJ4 definitions for common North American & global CRSs.
 * Note: In PROJ4, +x_0 and +y_0 are ALWAYS in meters; +units=us-ft / +units=ft / +units=m
 * converts output/input coordinates to/from the target linear unit.
 */
const EPSG_CATALOG: Record<number, EpsgCatalogEntry> = {
  // Geographic
  4326: {
    name: 'WGS 84 (Geographic Lat/Lon)',
    group: 'Geographic',
    units: 'degrees',
    def: '+proj=longlat +datum=WGS84 +no_defs',
  },
  4269: {
    name: 'NAD83 (Geographic Lat/Lon)',
    group: 'Geographic',
    units: 'degrees',
    def: '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs',
  },
  6318: {
    name: 'NAD83(2011) (Geographic Lat/Lon)',
    group: 'Geographic',
    units: 'degrees',
    def: '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs',
  },
  4267: {
    name: 'NAD27 (Geographic Lat/Lon)',
    group: 'Geographic',
    units: 'degrees',
    def: '+proj=longlat +datum=NAD27 +no_defs',
  },

  // Global / National Projected
  3857: {
    name: 'WGS 84 / Web Mercator (Pseudo-Mercator)',
    group: 'Global / National',
    units: 'meters',
    def: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
  },
  3785: {
    name: 'WGS 84 / Web Mercator (Legacy 3785)',
    group: 'Global / National',
    units: 'meters',
    def: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
  },
  900913: {
    name: 'WGS 84 / Web Mercator (900913)',
    group: 'Global / National',
    units: 'meters',
    def: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
  },
  5070: {
    name: 'NAD83 / Conus Albers Equal Area (m)',
    group: 'Global / National',
    units: 'meters',
    def: '+proj=aea +lat_0=23 +lon_0=-96 +lat_1=29.5 +lat_2=45.5 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  5072: {
    name: 'NAD83(NSRS2007) / Conus Albers (m)',
    group: 'Global / National',
    units: 'meters',
    def: '+proj=aea +lat_0=23 +lon_0=-96 +lat_1=29.5 +lat_2=45.5 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },

  // Virginia State Plane (NAD83, NAD83(2011), HARN, meters & ftUS)
  2284: {
    name: 'NAD83 / Virginia South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-78.5 +lat_1=37.9666666666667 +lat_2=36.7666666666667 +x_0=3500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  6595: {
    name: 'NAD83(2011) / Virginia South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-78.5 +lat_1=37.9666666666667 +lat_2=36.7666666666667 +x_0=3500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2925: {
    name: 'NAD83(HARN) / Virginia South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-78.5 +lat_1=37.9666666666667 +lat_2=36.7666666666667 +x_0=3500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  32147: {
    name: 'NAD83 / Virginia South (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-78.5 +lat_1=37.9666666666667 +lat_2=36.7666666666667 +x_0=3500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  6594: {
    name: 'NAD83(2011) / Virginia South (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-78.5 +lat_1=37.9666666666667 +lat_2=36.7666666666667 +x_0=3500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  2283: {
    name: 'NAD83 / Virginia North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37.6666666666667 +lon_0=-78.5 +lat_1=39.2 +lat_2=38.0333333333333 +x_0=3500000 +y_0=2000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  6593: {
    name: 'NAD83(2011) / Virginia North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37.6666666666667 +lon_0=-78.5 +lat_1=39.2 +lat_2=38.0333333333333 +x_0=3500000 +y_0=2000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2924: {
    name: 'NAD83(HARN) / Virginia North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37.6666666666667 +lon_0=-78.5 +lat_1=39.2 +lat_2=38.0333333333333 +x_0=3500000 +y_0=2000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  32146: {
    name: 'NAD83 / Virginia North (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=37.6666666666667 +lon_0=-78.5 +lat_1=39.2 +lat_2=38.0333333333333 +x_0=3500000 +y_0=2000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  6592: {
    name: 'NAD83(2011) / Virginia North (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=37.6666666666667 +lon_0=-78.5 +lat_1=39.2 +lat_2=38.0333333333333 +x_0=3500000 +y_0=2000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  3968: {
    name: 'NAD83 / Virginia Lambert (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=36 +lon_0=-79.5 +lat_1=37 +lat_2=39.5 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },

  // West Virginia State Plane
  6601: {
    name: 'NAD83(2011) / West Virginia South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37 +lon_0=-81 +lat_1=38.8833333333333 +lat_2=37.4833333333333 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  26853: {
    name: 'NAD83 / West Virginia South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37 +lon_0=-81 +lat_1=38.8833333333333 +lat_2=37.4833333333333 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  32151: {
    name: 'NAD83 / West Virginia South (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=37 +lon_0=-81 +lat_1=38.8833333333333 +lat_2=37.4833333333333 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  6599: {
    name: 'NAD83(2011) / West Virginia North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=38.5 +lon_0=-79.5 +lat_1=40.25 +lat_2=39 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  26852: {
    name: 'NAD83 / West Virginia North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=38.5 +lon_0=-79.5 +lat_1=40.25 +lat_2=39 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  32150: {
    name: 'NAD83 / West Virginia North (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=38.5 +lon_0=-79.5 +lat_1=40.25 +lat_2=39 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },

  // Kentucky State Plane
  2247: {
    name: 'NAD83 / Kentucky South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-85.75 +lat_1=37.9333333333333 +lat_2=36.7333333333333 +x_0=500000 +y_0=500000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  6475: {
    name: 'NAD83(2011) / Kentucky South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-85.75 +lat_1=37.9333333333333 +lat_2=36.7333333333333 +x_0=500000 +y_0=500000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2246: {
    name: 'NAD83 / Kentucky North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37.5 +lon_0=-84.25 +lat_1=37.9666666666667 +lat_2=38.9666666666667 +x_0=500000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  6473: {
    name: 'NAD83(2011) / Kentucky North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37.5 +lon_0=-84.25 +lat_1=37.9666666666667 +lat_2=38.9666666666667 +x_0=500000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  3089: {
    name: 'NAD83 / Kentucky Single Zone (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-85.75 +lat_1=37.0833333333333 +lat_2=38.6666666666667 +x_0=1500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  3088: {
    name: 'NAD83 / Kentucky Single Zone (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=36.3333333333333 +lon_0=-85.75 +lat_1=37.0833333333333 +lat_2=38.6666666666667 +x_0=1500000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },

  // Tennessee, North Carolina, Ohio, Pennsylvania, Maryland
  2274: {
    name: 'NAD83 / Tennessee (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=34.3333333333333 +lon_0=-86 +lat_1=36.4166666666667 +lat_2=35.25 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  6576: {
    name: 'NAD83(2011) / Tennessee (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=34.3333333333333 +lon_0=-86 +lat_1=36.4166666666667 +lat_2=35.25 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  32136: {
    name: 'NAD83 / Tennessee (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=34.3333333333333 +lon_0=-86 +lat_1=36.4166666666667 +lat_2=35.25 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  2264: {
    name: 'NAD83 / North Carolina (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=33.75 +lon_0=-79 +lat_1=36.1666666666667 +lat_2=34.3333333333333 +x_0=609601.22 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  6543: {
    name: 'NAD83(2011) / North Carolina (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=33.75 +lon_0=-79 +lat_1=36.1666666666667 +lat_2=34.3333333333333 +x_0=609601.22 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  32119: {
    name: 'NAD83 / North Carolina (m)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'meters',
    def: '+proj=lcc +lat_0=33.75 +lon_0=-79 +lat_1=36.1666666666667 +lat_2=34.3333333333333 +x_0=609601.22 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  },
  3734: {
    name: 'NAD83 / Ohio North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=39.6666666666667 +lon_0=-82.5 +lat_1=41.7 +lat_2=40.4333333333333 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  3735: {
    name: 'NAD83 / Ohio South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=38 +lon_0=-82.5 +lat_1=40.0333333333333 +lat_2=38.7333333333333 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2271: {
    name: 'NAD83 / Pennsylvania North (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=40.1666666666667 +lon_0=-77.75 +lat_1=41.95 +lat_2=40.8833333333333 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2272: {
    name: 'NAD83 / Pennsylvania South (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=39.3333333333333 +lon_0=-77.75 +lat_1=40.9666666666667 +lat_2=39.9333333333333 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2248: {
    name: 'NAD83 / Maryland (ftUS)',
    group: 'US State Plane — Appalachia & Mid-Atlantic',
    units: 'feet',
    def: '+proj=lcc +lat_0=37.6666666666667 +lon_0=-77 +lat_1=39.45 +lat_2=38.3 +x_0=400000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },

  // Other Major US State Plane zones
  2227: {
    name: 'NAD83 / California Zone 3 (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=lcc +lat_0=36.5 +lon_0=-120.5 +lat_1=38.4333333333333 +lat_2=37.0666666666667 +x_0=2000000 +y_0=500000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2229: {
    name: 'NAD83 / California Zone 5 (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=lcc +lat_0=33.5 +lon_0=-118 +lat_1=35.4666666666667 +lat_2=34.0333333333333 +x_0=2000000 +y_0=500000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2232: {
    name: 'NAD83 / Colorado Central (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=lcc +lat_0=37.8333333333333 +lon_0=-105.5 +lat_1=39.75 +lat_2=38.45 +x_0=914401.8289 +y_0=304800.6096 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2236: {
    name: 'NAD83 / Florida East (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=tmerc +lat_0=24.3333333333333 +lon_0=-81 +k=0.999941177 +x_0=200000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2240: {
    name: 'NAD83 / Georgia West (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=tmerc +lat_0=30 +lon_0=-84.1666666666667 +k=0.9999 +x_0=700000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2276: {
    name: 'NAD83 / Texas North Central (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=lcc +lat_0=31.6666666666667 +lon_0=-98.5 +lat_1=33.9666666666667 +lat_2=32.1333333333333 +x_0=600000 +y_0=2000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2277: {
    name: 'NAD83 / Texas Central (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=lcc +lat_0=29.6666666666667 +lon_0=-100.333333333333 +lat_1=31.8833333333333 +lat_2=30.1166666666667 +x_0=700000 +y_0=3000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
  2263: {
    name: 'NAD83 / New York Long Island (ftUS)',
    group: 'US State Plane — Other Regions',
    units: 'feet',
    def: '+proj=lcc +lat_0=40.1666666666667 +lon_0=-74 +lat_1=41.0333333333333 +lat_2=40.6666666666667 +x_0=300000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=us-ft +no_defs',
  },
};

/** Resolve an EPSG integer code (including any UTM zone dynamically) to a PROJ4 definition */
export function resolveEpsgNumber(epsg: number): ResolvedProjection | null {
  if (!Number.isFinite(epsg) || epsg <= 0 || epsg === 32767) return null;

  const entry = EPSG_CATALOG[epsg];
  if (entry) {
    return {
      code: `EPSG:${epsg}`,
      def: entry.def,
      label: `EPSG:${epsg} — ${entry.name}`,
      units: entry.units,
    };
  }

  // WGS 84 UTM North (32601..32660)
  if (epsg >= 32601 && epsg <= 32660) {
    const zone = epsg - 32600;
    return {
      code: `EPSG:${epsg}`,
      def: `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`,
      label: `EPSG:${epsg} — WGS 84 / UTM Zone ${zone}N`,
      units: 'meters',
    };
  }

  // WGS 84 UTM South (32701..32760)
  if (epsg >= 32701 && epsg <= 32760) {
    const zone = epsg - 32700;
    return {
      code: `EPSG:${epsg}`,
      def: `+proj=utm +zone=${zone} +south +datum=WGS84 +units=m +no_defs`,
      label: `EPSG:${epsg} — WGS 84 / UTM Zone ${zone}S`,
      units: 'meters',
    };
  }

  // NAD83 UTM North (26901..26923)
  if (epsg >= 26901 && epsg <= 26923) {
    const zone = epsg - 26900;
    return {
      code: `EPSG:${epsg}`,
      def: `+proj=utm +zone=${zone} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`,
      label: `EPSG:${epsg} — NAD83 / UTM Zone ${zone}N`,
      units: 'meters',
    };
  }

  // NAD83(2011) UTM North (6330..6350 => zones 1..21; 6330=1N .. 6350=21N? Actually EPSG:6339=10N .. 6349=20N, offset 6329!)
  if (epsg >= 6330 && epsg <= 6350) {
    const zone = epsg - 6329;
    return {
      code: `EPSG:${epsg}`,
      def: `+proj=utm +zone=${zone} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`,
      label: `EPSG:${epsg} — NAD83(2011) / UTM Zone ${zone}N`,
      units: 'meters',
    };
  }

  // NAD27 UTM North (26701..26723)
  if (epsg >= 26701 && epsg <= 26723) {
    const zone = epsg - 26700;
    return {
      code: `EPSG:${epsg}`,
      def: `+proj=utm +zone=${zone} +datum=NAD27 +units=m +no_defs`,
      label: `EPSG:${epsg} — NAD27 / UTM Zone ${zone}N`,
      units: 'meters',
    };
  }

  return null;
}

/** Detect units from a PROJ4 or WKT string */
function inferUnitsFromDef(def: string): 'degrees' | 'meters' | 'feet' {
  const lower = def.toLowerCase();
  if (lower.includes('+proj=longlat') || (lower.startsWith('geogcs[') && !lower.includes('projcs['))) {
    return 'degrees';
  }
  if (
    lower.includes('+units=us-ft') ||
    lower.includes('+units=ft') ||
    lower.includes('foot_us') ||
    lower.includes('us_survey_foot') ||
    lower.includes('unit["foot') ||
    lower.includes('unit["us survey foot')
  ) {
    return 'feet';
  }
  return 'meters';
}

/** Match human-readable CRS citation text (e.g. from GeoTIFF PCSCitationGeoKey or .prj name) */
export function matchCitationToEpsg(citation: string): ResolvedProjection | null {
  const up = citation.toUpperCase();

  // Direct EPSG:xxxx in citation
  const epsgMatch = up.match(/EPSG[\s:_-]*(\d{4,6})/);
  if (epsgMatch) {
    const hit = resolveEpsgNumber(Number(epsgMatch[1]));
    if (hit) return hit;
  }

  if (up.includes('PSEUDO') && up.includes('MERCATOR')) return resolveEpsgNumber(3857);
  if (up.includes('AUXILIARY_SPHERE') || up.includes('WEB MERCATOR')) return resolveEpsgNumber(3857);

  const isFeet = up.includes('FOOT') || up.includes('FEET') || up.includes('FTUS') || up.includes('FT');
  if (up.includes('VIRGINIA') && up.includes('SOUTH')) {
    return resolveEpsgNumber(isFeet ? 2284 : 32147);
  }
  if (up.includes('VIRGINIA') && up.includes('NORTH')) {
    return resolveEpsgNumber(isFeet ? 2283 : 32146);
  }
  if (up.includes('WEST') && up.includes('VIRGINIA') && up.includes('SOUTH')) {
    return resolveEpsgNumber(isFeet ? 26853 : 32151);
  }
  if (up.includes('WEST') && up.includes('VIRGINIA') && up.includes('NORTH')) {
    return resolveEpsgNumber(isFeet ? 26852 : 32150);
  }
  if (up.includes('KENTUCKY') && up.includes('SOUTH')) return resolveEpsgNumber(2247);
  if (up.includes('KENTUCKY') && up.includes('NORTH')) return resolveEpsgNumber(2246);
  if (up.includes('KENTUCKY') && up.includes('SINGLE')) return resolveEpsgNumber(isFeet ? 3089 : 3088);
  if (up.includes('TENNESSEE')) return resolveEpsgNumber(isFeet ? 2274 : 32136);
  if (up.includes('NORTH') && up.includes('CAROLINA')) return resolveEpsgNumber(isFeet ? 2264 : 32119);
  if (up.includes('OHIO') && up.includes('NORTH')) return resolveEpsgNumber(3734);
  if (up.includes('OHIO') && up.includes('SOUTH')) return resolveEpsgNumber(3735);
  if (up.includes('PENNSYLVANIA') && up.includes('NORTH')) return resolveEpsgNumber(2271);
  if (up.includes('PENNSYLVANIA') && up.includes('SOUTH')) return resolveEpsgNumber(2272);
  if (up.includes('MARYLAND')) return resolveEpsgNumber(2248);

  const utmMatch = up.match(/UTM[\s_]*ZONE[\s_]*(\d{1,2})\s*([NS])?/);
  if (utmMatch) {
    const zone = Number(utmMatch[1]);
    const north = utmMatch[2] !== 'S';
    if (zone >= 1 && zone <= 60) {
      const code = north
        ? up.includes('NAD83') || up.includes('NAD_1983')
          ? 26900 + zone
          : 32600 + zone
        : 32700 + zone;
      return resolveEpsgNumber(code);
    }
  }

  return null;
}

/**
 * Resolve ANY CRS identifier (EPSG:xxxx, custom CRS code, raw PROJ4 string, or ESRI/OGC WKT .prj string)
 * into a validated proj4-compatible ResolvedProjection.
 */
export function resolveProj4Def(
  crsOrWkt: string,
  customCrsList?: CRSDefinition[]
): ResolvedProjection | null {
  const trimmed = (crsOrWkt || '').trim();
  if (!trimmed) return null;

  // 1. Check user custom CRS list first
  if (customCrsList && customCrsList.length > 0) {
    const found = customCrsList.find(
      (c) => c.code.toUpperCase() === trimmed.toUpperCase()
    );
    if (found) {
      const candidate = (found.proj4 || found.wkt || '').trim();
      if (candidate && canProj4Parse(candidate)) {
        return {
          code: found.code,
          def: candidate,
          label: `${found.code} — ${found.name}`,
          units: found.units,
          source: 'Custom CRS',
        };
      }
    }
  }

  // 2. EPSG:xxxx or bare numeric EPSG code
  const epsgMatch = trimmed.match(/^(?:EPSG:)?(\d{4,6})$/i);
  if (epsgMatch) {
    const hit = resolveEpsgNumber(Number(epsgMatch[1]));
    if (hit) return { ...hit, source: 'EPSG Registry' };
  }

  // 3. Raw PROJ4 string (+proj=...)
  if (trimmed.includes('+proj=')) {
    if (canProj4Parse(trimmed)) {
      return {
        code: 'CUSTOM_PROJ4',
        def: trimmed,
        label: 'Custom PROJ4',
        units: inferUnitsFromDef(trimmed),
        source: 'PROJ4',
      };
    }
  }

  // 4. Raw WKT string (PROJCS[...] or GEOGCS[...])
  if (trimmed.includes('PROJCS[') || trimmed.includes('GEOGCS[') || trimmed.includes('PROJCRS[')) {
    // Extract a nice display name from the WKT header
    const nameMatch = trimmed.match(/(?:PROJCS|GEOGCS|PROJCRS)\["([^"]+)"/i);
    const wktName = nameMatch?.[1] || 'WKT Projection';
    // Try direct proj4 parsing of WKT first!
    if (canProj4Parse(trimmed)) {
      const cited = matchCitationToEpsg(trimmed);
      return {
        code: cited?.code ?? wktName,
        def: trimmed,
        label: cited ? `${cited.code} — ${wktName}` : wktName,
        units: inferUnitsFromDef(trimmed),
        source: 'WKT (.prj)',
      };
    }
    // Fallback: match citation inside WKT if proj4 couldn't parse a newer WKT2 dialect
    const cited = matchCitationToEpsg(trimmed);
    if (cited) {
      return { ...cited, source: 'WKT Citation' };
    }
  }

  // 5. Try matching a plain citation string
  const cited = matchCitationToEpsg(trimmed);
  if (cited) return { ...cited, source: 'Citation Match' };

  return null;
}

function canProj4Parse(def: string): boolean {
  try {
    proj4(def, 'EPSG:4326');
    return true;
  } catch {
    return false;
  }
}

/**
 * Synthesize an exact PROJ4 string directly from GeoTIFF GeoKeys!
 * Handles:
 * 1. Standard ProjectedCSTypeGeoKey (EPSG codes including State Plane, UTM, Albers, Web Mercator)
 * 2. User-Defined ProjectedCSTypeGeoKey = 32767 using explicit GeoTIFF projection parameters
 *    (LCC 2SP/1SP, Transverse Mercator, Albers Equal Area, Mercator, Polar Stereographic, etc.)
 * 3. Geographic-only GeoTIFFs (GeographicTypeGeoKey = 4326 / 4269 / 4267 / 6318)
 * 4. Citation matching (PCSCitationGeoKey / GTCitationGeoKey)
 */
export function resolveGeoKeysToProj4(
  geoKeys: Record<string, unknown>,
  customCrsList?: CRSDefinition[]
): ResolvedProjection | null {
  if (!geoKeys || Object.keys(geoKeys).length === 0) return null;

  const num = (key: string): number | undefined => {
    const v = geoKeys[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const str = (key: string): string => {
    const v = geoKeys[key];
    return typeof v === 'string' ? v.trim() : '';
  };

  const projectedEpsg = num('ProjectedCSTypeGeoKey');
  const geographicEpsg = num('GeographicTypeGeoKey');
  const modelType = num('GTModelTypeGeoKey'); // 1=Projected, 2=Geographic, 3=Geocentric
  const pcsCitation = str('PCSCitationGeoKey');
  const gtCitation = str('GTCitationGeoKey');
  const citation = pcsCitation || gtCitation;

  // 1. Standard ProjectedCSTypeGeoKey (except 32767 = User-Defined)
  if (projectedEpsg && projectedEpsg !== 32767) {
    const direct = resolveEpsgNumber(projectedEpsg);
    if (direct) {
      return { ...direct, source: `GeoTIFF EPSG:${projectedEpsg}` };
    }
    const customHit = resolveProj4Def(`EPSG:${projectedEpsg}`, customCrsList);
    if (customHit) {
      return { ...customHit, source: `GeoTIFF EPSG:${projectedEpsg}` };
    }
  }

  // 2. Direct parameter synthesis from GeoTIFF GeoKeys (handles 32767 user-defined & unlisted EPSGs!)
  const coordTrans = num('ProjCoordTransGeoKey');
  if (coordTrans !== undefined) {
    const linearUnitCode = num('ProjLinearUnitsGeoKey');
    const customUnitSize = num('ProjLinearUnitSizeGeoKey');

    let unitToMeters = 1.0;
    let unitsFlag = '+units=m';
    let unitsLabel: 'meters' | 'feet' = 'meters';

    if (linearUnitCode === 9003) {
      unitToMeters = US_FT_TO_M;
      unitsFlag = '+units=us-ft';
      unitsLabel = 'feet';
    } else if (linearUnitCode === 9002) {
      unitToMeters = FT_TO_M;
      unitsFlag = '+units=ft';
      unitsLabel = 'feet';
    } else if (customUnitSize && customUnitSize > 0) {
      unitToMeters = customUnitSize;
      unitsFlag = `+to_meter=${customUnitSize}`;
      unitsLabel = Math.abs(customUnitSize - FT_TO_M) < 0.01 ? 'feet' : 'meters';
    }

    // Ellipsoid / Datum
    const datumCode = num('GeogGeodeticDatumGeoKey');
    const ellpsCode = num('GeogEllipsoidGeoKey');
    let datumFlags = '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0';
    if (geographicEpsg === 4326 || datumCode === 6326 || ellpsCode === 7030) {
      datumFlags = '+datum=WGS84';
    } else if (geographicEpsg === 4267 || datumCode === 6267 || ellpsCode === 7008) {
      datumFlags = '+datum=NAD27';
    }

    const lat0 =
      num('ProjFalseOriginLatGeoKey') ??
      num('ProjNatOriginLatGeoKey') ??
      num('ProjCenterLatGeoKey') ??
      0;
    const lon0 =
      num('ProjFalseOriginLongGeoKey') ??
      num('ProjNatOriginLongGeoKey') ??
      num('ProjCenterLongGeoKey') ??
      num('ProjStraightVertPoleLongGeoKey') ??
      0;
    const lat1 = num('ProjStdParallel1GeoKey');
    const lat2 = num('ProjStdParallel2GeoKey');
    const k0 = num('ProjScaleAtNatOriginGeoKey') ?? num('ProjScaleAtCenterGeoKey');

    // Per GeoTIFF spec, false easting/northing keys are expressed in ProjLinearUnitsGeoKey.
    // PROJ4 requires +x_0 and +y_0 in METERS.
    const rawX0 = num('ProjFalseOriginEastingGeoKey') ?? num('ProjFalseEastingGeoKey') ?? 0;
    const rawY0 = num('ProjFalseOriginNorthingGeoKey') ?? num('ProjFalseNorthingGeoKey') ?? 0;
    const x0M = rawX0 * unitToMeters;
    const y0M = rawY0 * unitToMeters;

    let projDef: string | null = null;
    if (coordTrans === 8) {
      // CT_LambertConfConic_2SP
      const p1 = lat1 ?? lat0;
      const p2 = lat2 ?? p1;
      projDef = `+proj=lcc +lat_0=${lat0} +lon_0=${lon0} +lat_1=${p1} +lat_2=${p2} +x_0=${x0M} +y_0=${y0M} ${datumFlags} ${unitsFlag} +no_defs`;
    } else if (coordTrans === 9) {
      // CT_LambertConfConic_1SP
      const k = k0 ?? 1.0;
      projDef = `+proj=lcc +lat_0=${lat0} +lon_0=${lon0} +lat_1=${lat0} +k_0=${k} +x_0=${x0M} +y_0=${y0M} ${datumFlags} ${unitsFlag} +no_defs`;
    } else if (coordTrans === 1) {
      // CT_TransverseMercator
      const k = k0 ?? 0.9996;
      projDef = `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=${k} +x_0=${x0M} +y_0=${y0M} ${datumFlags} ${unitsFlag} +no_defs`;
    } else if (coordTrans === 7) {
      // CT_Mercator
      const k = k0 ?? 1.0;
      const latTsPart = lat1 !== undefined ? `+lat_ts=${lat1}` : `+k=${k}`;
      projDef = `+proj=merc +lon_0=${lon0} ${latTsPart} +x_0=${x0M} +y_0=${y0M} ${datumFlags} ${unitsFlag} +no_defs`;
    } else if (coordTrans === 11) {
      // CT_AlbersEqualArea
      const p1 = lat1 ?? 29.5;
      const p2 = lat2 ?? 45.5;
      projDef = `+proj=aea +lat_0=${lat0} +lon_0=${lon0} +lat_1=${p1} +lat_2=${p2} +x_0=${x0M} +y_0=${y0M} ${datumFlags} ${unitsFlag} +no_defs`;
    } else if (coordTrans === 15) {
      // CT_PolarStereographic
      const latTs = lat0 >= 0 ? 90 : -90;
      const k = k0 ?? 1.0;
      projDef = `+proj=stere +lat_0=${latTs} +lat_ts=${lat0} +lon_0=${lon0} +k=${k} +x_0=${x0M} +y_0=${y0M} ${datumFlags} ${unitsFlag} +no_defs`;
    } else if (coordTrans === 24) {
      // CT_Sinusoidal
      projDef = `+proj=sinu +lon_0=${lon0} +x_0=${x0M} +y_0=${y0M} ${datumFlags} ${unitsFlag} +no_defs`;
    }

    if (projDef && canProj4Parse(projDef)) {
      const cleanLabel = citation
        ? citation.replace(/\|+/g, ' · ').replace(/\s+/g, ' ').trim()
        : projectedEpsg && projectedEpsg !== 32767
          ? `EPSG:${projectedEpsg} (GeoKeys)`
          : 'GeoTIFF Custom Projection';
      return {
        code: projectedEpsg && projectedEpsg !== 32767 ? `EPSG:${projectedEpsg}` : 'GEOTIFF_CUSTOM',
        def: projDef,
        label: cleanLabel,
        units: unitsLabel,
        source: 'GeoTIFF GeoKeys',
      };
    }
  }

  // 3. Citation text fallback (when GeoTIFF has PCSCitationGeoKey / GTCitationGeoKey)
  if (citation) {
    const cited = matchCitationToEpsg(citation);
    if (cited) {
      return { ...cited, source: 'GeoTIFF Citation' };
    }
  }

  // 4. Geographic-only GeoTIFF (ModelType = 2 or GeographicTypeGeoKey present without projected CRS)
  if (modelType === 2 || (!projectedEpsg && geographicEpsg)) {
    const geoHit = resolveEpsgNumber(geographicEpsg ?? 4326) ?? resolveEpsgNumber(4326)!;
    return { ...geoHit, source: `GeoTIFF Geographic (${geoHit.code})` };
  }

  return null;
}

const WGS84_DEF = '+proj=longlat +datum=WGS84 +no_defs';

/** Transform [x, y] from any supported CRS / PROJ4 / WKT to WGS84 [lon, lat] */
export function projectToWGS84(
  coord: [number, number],
  fromDefOrCode: string,
  customCrsList?: CRSDefinition[]
): LonLat | null {
  try {
    const resolved = resolveProj4Def(fromDefOrCode, customCrsList);
    const def = resolved?.def ?? fromDefOrCode;
    if (resolved?.units === 'degrees' || def === WGS84_DEF) {
      if (
        Number.isFinite(coord[0]) &&
        Number.isFinite(coord[1]) &&
        coord[0] >= -180.5 &&
        coord[0] <= 180.5 &&
        coord[1] >= -90.5 &&
        coord[1] <= 90.5
      ) {
        return [coord[0], coord[1]];
      }
      return null;
    }
    const [lon, lat] = proj4(def, WGS84_DEF, [coord[0], coord[1]]);
    if (
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      lon < -180.5 ||
      lon > 180.5 ||
      lat < -89.99 ||
      lat > 89.99
    ) {
      return null;
    }
    return [lon, lat];
  } catch {
    return null;
  }
}

/** Transform WGS84 [lon, lat] to any supported CRS / PROJ4 / WKT [x, y] */
export function projectFromWGS84(
  coord: LonLat,
  toDefOrCode: string,
  customCrsList?: CRSDefinition[]
): [number, number] | null {
  try {
    const resolved = resolveProj4Def(toDefOrCode, customCrsList);
    const def = resolved?.def ?? toDefOrCode;
    if (resolved?.units === 'degrees' || def === WGS84_DEF) {
      return [coord[0], coord[1]];
    }
    const [x, y] = proj4(WGS84_DEF, def, [coord[0], coord[1]]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return [x, y];
  } catch {
    return null;
  }
}

/** Curated grouped CRS list for dropdown pickers (TIFF Import Modal, etc.) */
export const CRS_PICKER_OPTIONS: CRSPickerOption[] = [
  { code: 'EPSG:4326', label: 'EPSG:4326 — WGS 84 (Lat/Lon Degrees)', group: 'Geographic', units: 'degrees' },
  { code: 'EPSG:4269', label: 'EPSG:4269 — NAD83 (Lat/Lon Degrees)', group: 'Geographic', units: 'degrees' },
  { code: 'EPSG:3857', label: 'EPSG:3857 — WGS 84 / Web Mercator (m)', group: 'Global / National', units: 'meters' },
  { code: 'EPSG:5070', label: 'EPSG:5070 — NAD83 / Conus Albers (m)', group: 'Global / National', units: 'meters' },

  // UTM Zones (North America primary + common)
  { code: 'EPSG:26917', label: 'EPSG:26917 — NAD83 / UTM Zone 17N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:32617', label: 'EPSG:32617 — WGS 84 / UTM Zone 17N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26918', label: 'EPSG:26918 — NAD83 / UTM Zone 18N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:32618', label: 'EPSG:32618 — WGS 84 / UTM Zone 18N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26916', label: 'EPSG:26916 — NAD83 / UTM Zone 16N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:32616', label: 'EPSG:32616 — WGS 84 / UTM Zone 16N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26915', label: 'EPSG:26915 — NAD83 / UTM Zone 15N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26914', label: 'EPSG:26914 — NAD83 / UTM Zone 14N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26913', label: 'EPSG:26913 — NAD83 / UTM Zone 13N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26912', label: 'EPSG:26912 — NAD83 / UTM Zone 12N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26911', label: 'EPSG:26911 — NAD83 / UTM Zone 11N (m)', group: 'UTM Zones', units: 'meters' },
  { code: 'EPSG:26910', label: 'EPSG:26910 — NAD83 / UTM Zone 10N (m)', group: 'UTM Zones', units: 'meters' },

  // Appalachia & Mid-Atlantic State Plane
  { code: 'EPSG:2284', label: 'EPSG:2284 — NAD83 / Virginia South (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:6595', label: 'EPSG:6595 — NAD83(2011) / Virginia South (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:32147', label: 'EPSG:32147 — NAD83 / Virginia South (m)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'meters' },
  { code: 'EPSG:2283', label: 'EPSG:2283 — NAD83 / Virginia North (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:6593', label: 'EPSG:6593 — NAD83(2011) / Virginia North (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:32146', label: 'EPSG:32146 — NAD83 / Virginia North (m)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'meters' },
  { code: 'EPSG:26853', label: 'EPSG:26853 — NAD83 / West Virginia South (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:6601', label: 'EPSG:6601 — NAD83(2011) / West Virginia South (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:26852', label: 'EPSG:26852 — NAD83 / West Virginia North (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:2247', label: 'EPSG:2247 — NAD83 / Kentucky South (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:2246', label: 'EPSG:2246 — NAD83 / Kentucky North (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:3089', label: 'EPSG:3089 — NAD83 / Kentucky Single Zone (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:2274', label: 'EPSG:2274 — NAD83 / Tennessee (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:2264', label: 'EPSG:2264 — NAD83 / North Carolina (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:3734', label: 'EPSG:3734 — NAD83 / Ohio North (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:3735', label: 'EPSG:3735 — NAD83 / Ohio South (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:2271', label: 'EPSG:2271 — NAD83 / Pennsylvania North (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:2272', label: 'EPSG:2272 — NAD83 / Pennsylvania South (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },
  { code: 'EPSG:2248', label: 'EPSG:2248 — NAD83 / Maryland (ftUS)', group: 'US State Plane — Appalachia & Mid-Atlantic', units: 'feet' },

  // Other US State Plane
  { code: 'EPSG:2227', label: 'EPSG:2227 — NAD83 / California Zone 3 (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
  { code: 'EPSG:2229', label: 'EPSG:2229 — NAD83 / California Zone 5 (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
  { code: 'EPSG:2232', label: 'EPSG:2232 — NAD83 / Colorado Central (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
  { code: 'EPSG:2236', label: 'EPSG:2236 — NAD83 / Florida East (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
  { code: 'EPSG:2240', label: 'EPSG:2240 — NAD83 / Georgia West (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
  { code: 'EPSG:2276', label: 'EPSG:2276 — NAD83 / Texas North Central (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
  { code: 'EPSG:2277', label: 'EPSG:2277 — NAD83 / Texas Central (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
  { code: 'EPSG:2263', label: 'EPSG:2263 — NAD83 / New York Long Island (ftUS)', group: 'US State Plane — Other Regions', units: 'feet' },
];
