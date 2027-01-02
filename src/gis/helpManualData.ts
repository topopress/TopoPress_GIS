/**
 * TopoPress GIS — Living User Manual & Engineering Calculations Reference
 *
 * MAINTENANCE CONTRACT:
 * Whenever new features, tools, formats, or engineering calculations are added
 * to TopoPress GIS, update the relevant chapter(s) and MANUAL_CHANGELOG below
 * (and keep /HELP_MANUAL.md synchronized).
 */

import demCompareImg from '../assets/images/manual_dem_compare_cutfill_1798817965429.jpg';
import miningStratigraphyImg from '../assets/images/manual_mining_stratigraphy_1798817966063.jpg';
import surfacePitImg from '../assets/images/manual_surface_pit_benches_1798817965347.jpg';
import undergroundPillarsImg from '../assets/images/manual_underground_pillars_1798817965698.jpg';

export type ManualSvgDiagramId =
  | 'bilinear-cell'
  | 'cutfill-prism'
  | 'strata-column'
  | 'pit-frustum'
  | 'pillar-plan'
  | 'polygon-offset';

export interface ManualFormulaVar {
  symbol: string;
  meaning: string;
  units?: string;
}

export interface ManualFormulaBlock {
  title: string;
  equation: string;
  secondaryEquations?: string[];
  description: string;
  variables: ManualFormulaVar[];
  workedExample?: {
    title: string;
    inputs: string;
    steps: string[];
    result: string;
  };
}

export interface ManualIllustration {
  src: string;
  alt: string;
  caption: string;
  figureNumber: string;
}

export interface ManualSection {
  id: string;
  heading: string;
  summary: string;
  paragraphs?: string[];
  steps?: string[];
  bulletPoints?: Array<{ term: string; detail: string }>;
  illustration?: ManualIllustration;
  svgDiagram?: {
    id: ManualSvgDiagramId;
    title: string;
    caption: string;
  };
  formulas?: ManualFormulaBlock[];
  table?: {
    headers: string[];
    rows: string[][];
  };
  tip?: string;
}

export interface ManualChapter {
  id: string;
  number: string;
  title: string;
  shortTitle: string;
  category: 'Core GIS' | 'Vector & Raster' | 'Calculations & Modeling' | 'Output & Reference';
  subtitle: string;
  sections: ManualSection[];
}

export const MANUAL_LAST_UPDATED = 'January 2027';

export const MANUAL_CHANGELOG: Array<{ date: string; summary: string }> = [
  {
    date: 'Current Release',
    summary:
      'Replaced the USGS 3DEP 1m Elevation WMS catalog option with the USGS Hillshade Multidirectional XYZ tile layer, and rebuilt the MBTiles 1.3 exporter for 100% verified multi-layer tile packing: every underlying XYZ, 3DEP ImageServer (USGS Hillshade Multidirectional), WMS, and local MBTiles source tile is now strictly awaited, decoded, pinned against LRU eviction, and retried through 1m blurry-tile quality self-healing before compositing—eliminating missing or blurry zoomed-in hillshade tiles even when never pre-cached on screen. Added adaptive 4×4 chunks for dynamic ImageServer/WMS layers, exact crop-polygon tile skipping, non-throttled MessageChannel yielding, over-zoom basemap notices, live packed-MB / verified-tile / speed / ETA readouts, and automatic ~480 MB multi-part .mbtiles splitting for >750 MB exports.',
  },
  {
    date: 'Large-Area Contour & DXF Update',
    summary:
      'Engineered large-area 1,500+ acre 1 ft contour performance: added Elevation-Band Streaming contour extraction with a live progress bar and active Cancel button, zero-string integer stitching, Multi-LOD pyramid 2D canvas rendering for smooth 60 FPS panning/zooming, and a chunked streaming AutoCAD R12 DXF Blob exporter (with live progress bar) that handles multi-million-vertex contour files without memory crashes. Updated Contour Generator defaults to 5 ft interval, 5 ft DEM sampling resolution, 25% simplification, 15 ft short closed-loop discard, and clean CAD gray styling (Intermediate RGB 153,153,153 / Index RGB 101,101,101).',
  },
  {
    date: 'Contour Engine & CAD Update',
    summary:
      'Added a Global Mapper-style Simplification tab to the Contour Generator (0–100% Douglas-Peucker vertex-reduction slider with live lateral tolerance readout, Slope-Aware Topology-Safe Highwall Guard that prevents crossings on steep cliffs, and Discard Short Closed Contour Loops filter); upgraded Contour Generator to Monotone Bicubic (PCHIP) Surface Refinement + CONREC 4-Triangle Marching Triangles with up to 5,000 exact contour levels; added independent "Include contour elevation labels" toggle for AutoCAD DXF export and fixed DWG TrueView R12 compliance.',
  },
  {
    date: 'Vector & Editing Update',
    summary:
      'Added Delete Selected Feature tool, Add Vertex and Delete Vertex interactive tools, Rectangle / Shift-Square digitizing, and Exact Polygon Offset Buffer dialog (Inside/Outside + new layer).',
  },
  {
    date: 'Mining & Geology Module',
    summary:
      'Added Carlson-style Drillhole Manager, Strata & Quality Attribute Grids (IDW/TIN/Polynomial/Kriging), Interactive Stratigraphic Cross-Section & Fence Diagram, Multi-Seam Reserves, Surface Pit & Spoil Geometry, Mark-Bieniawski Underground Pillars, Pit Timing, and Haul Cycle Calculator.',
  },
  {
    date: 'Raster & Export Enhancements',
    summary:
      'Added TIFF RGB vs. Elevation DEM import selector with full Proj4 GeoKey verification, Live Non-Destructive Raster Crop by Polygon, Create Elevation Grid from Multi-Layer 3D Vectors, Google Imagery/Hybrid/Labels basemaps, and uncapped high-resolution JPG + JGW export.',
  },
];

export const HELP_MANUAL_CHAPTERS: ManualChapter[] = [
  {
    id: 'getting-started',
    number: '01',
    title: 'Getting Started & Workspace Layout',
    shortTitle: 'Getting Started',
    category: 'Core GIS',
    subtitle:
      'Navigate the TopoPress GIS desktop workspace, configure projections and units, and switch smoothly between 2D cartography, split view, and 3D terrain.',
    sections: [
      {
        id: 'workspace-anatomy',
        heading: 'Workspace Anatomy',
        summary:
          'TopoPress GIS is organized into a desktop cartography layout inspired by Global Mapper, QGIS, and Carlson Software.',
        bulletPoints: [
          {
            term: 'Top Menu Bar & Project Title',
            detail:
              'Provides File, Edit, View, Layer, Vector, Raster, Terrain, Mining, Export, Tools, Settings, and Help menus. Click the project name on the top-right to rename your project inline, or toggle Dark / Light theme.',
          },
          {
            term: 'Primary Action Toolbar',
            detail:
              'Quick access to Import, Online Layers, Print, Export, Web Viewer, navigation and digitizing tools, vertex editors, Terrain Profile, 3DEP Contours, DEM Compare, Mining Workbench, Buffer, and Viewport mode toggles (2D Map / Split / 3D Terrain).',
          },
          {
            term: 'Left Layer Stack Dock',
            detail:
              'Controls layer draw order (drag to reorder), visibility eye toggles, active layer selection, per-layer opacity slider, blend modes, and live filter search. Layers at the top of the list draw on top of lower layers.',
          },
          {
            term: 'Right Inspector Dock',
            detail:
              'Displays layer metadata, symbology (Single, Categorized, Graduated, Labels), raster shader controls, active crop mask management, and quick vector/raster actions for the currently selected layer.',
          },
          {
            term: 'Bottom Attribute Table & Status Bar',
            detail:
              'View -> Attribute Table opens the sortable attribute table for the active vector layer. The bottom status strip shows live cursor coordinates in the active CRS, live DEM elevation (shown only when an elevation grid layer is loaded in the project), zoom level, map scale denominator, and active EPSG code.',
          },
        ],
      },
      {
        id: 'navigation-viewports',
        heading: 'Map Navigation & 3D Terrain Modes',
        summary:
          'Pan, zoom, and inspect topography in 2D, side-by-side Split View, or interactive WebGL 3D Terrain.',
        steps: [
          'Use Mouse Wheel to zoom smoothly centered on the cursor position, or press + / - to zoom in steps.',
          'Hold Middle Mouse Button (or activate Pan with H) and drag to pan regardless of which drawing or editing tool is active.',
          'Click Full Extent (or press F) to fit all visible project layers into the viewport.',
          'Switch between 2D Map (2), Split View, and 3D Terrain (3) in the upper-right toolbar. In 3D Terrain mode, drag to orbit, right-drag to pan, scroll to zoom, and adjust Vertical Exaggeration (Z-Factor) and draped imagery layers.',
        ],
      },
      {
        id: 'crs-units-projects',
        heading: 'Coordinate Systems, Units & Project Files',
        summary:
          'Configure display coordinates and measurement units globally without altering source layer fidelity.',
        bulletPoints: [
          {
            term: 'Coordinate Reference Systems (CRS)',
            detail:
              'Open Settings (Ctrl+,) to choose WGS84 (EPSG:4326), Web Mercator (EPSG:3857), UTM Zones (NAD83 / WGS84), Virginia State Plane South (EPSG:2284, US Survey Feet), or custom Proj4 definitions.',
          },
          {
            term: 'Imperial & Metric Units',
            detail:
              'Switch between Imperial (ft, mi, acres, short tons, BCY) and Metric (m, km, ha, metric tonnes, BCM) via Settings -> Switch Units. Every coordinate readout, contour interval, DEM Compare volume, and Mining calculation updates automatically.',
          },
          {
            term: 'Project Persistence',
            detail:
              'Use File -> Save Project (.tpgis.json) to save layer stacks, symbology, viewport state, and custom settings, or File -> Open Project to restore a workspace.',
          },
        ],
      },
    ],
  },
  {
    id: 'importing-and-online',
    number: '02',
    title: 'Importing Data & Online Basemaps',
    shortTitle: 'Import & Basemaps',
    category: 'Core GIS',
    subtitle:
      'Load local vector, elevation, imagery, and MBTiles datasets with accurate georeferencing, and stream live USGS 3DEP and Google basemaps.',
    sections: [
      {
        id: 'tiff-import-choice',
        heading: 'GeoTIFF & TIFF Import (RGB Imagery vs. Elevation DEM)',
        summary:
          'When importing any .tif or .tiff file, TopoPress GIS opens the TIFF Import modal so you explicitly choose how the file is interpreted and verify its georeferencing.',
        steps: [
          'Click Import (or File -> Import Local File) and select a .tif / .tiff file (you may select a paired .tfw/.wld world file or .prj file alongside it).',
          'Choose Import Mode: Elevation DEM Grid (single-band Float32/Int16 elevations for hillshade, contours, profiles, and DEM Compare) or RGB Georeferenced Imagery (orthoimagery, scanned topo maps, or drone mosaics).',
          'Inspect the detected GeoKeys / CRS panel. TopoPress GIS resolves standard EPSG codes, State Plane (US Survey Feet & International Feet), UTM, Albers, and custom user-defined GeoTIFF GeoKeys (code 32767) via Proj4.',
          'If the file lacks embedded CRS tags, choose the source projection from the CRS selector (or paste a WKT / Proj4 string) and confirm vertical units (Meters or Feet) for DEM imports before clicking Import.',
        ],
        tip: 'For JPG/PNG aerial photos with World Files (.jgw, .pgw, .wld), select both the image and its world file together during import so affine placement and rotation are applied automatically.',
      },
      {
        id: 'supported-formats',
        heading: 'Supported Local File Formats',
        summary: 'Import multi-discipline GIS, CAD, GPS, and terrain data directly in the browser.',
        table: {
          headers: ['Category', 'Formats', 'Notes'],
          rows: [
            ['Vector GIS & CAD', 'GeoJSON, KML, KMZ, GPX, Shapefile (.zip/.shp+.dbf+.prj), DXF, CSV/XYZ', 'Preserves 3D Z-elevations on vertices for Elevation Grid generation'],
            ['Elevation DEMs', 'GeoTIFF (.tif/.tiff), ESRI ASCII Grid (.asc/.grd/.dem), Gridded XYZ', 'Auto-detects VerticalUnitsGeoKey (m/ft) and GDAL NoData values'],
            ['Imagery & Tiles', 'GeoTIFF RGB, JPG + JGW, PNG + PGW, Local MBTiles (.mbtiles)', 'Supports rotated affine world files and SQLite MBTiles 1.3 archives'],
            ['Drillholes & Assays', 'CSV / TSV / TXT (Single-file or Collar + Interval + Assay)', 'Configurable column mapping, CRS transform, and QA validation'],
          ],
        },
      },
      {
        id: 'online-basemaps',
        heading: 'Online Basemap Catalog & Self-Healing Tile Engine',
        summary:
          'Stream live topographic, elevation, satellite, and label overlay layers from USGS National Map, Google, and OpenStreetMap.',
        bulletPoints: [
          {
            term: 'Included Basemaps & Transparent Overlays',
            detail:
              'USGS US Topo, USGS Imagery Topo Hybrid, USGS Contours (ft) — Transparent Overlay (live National Map WMS PNG contours in feet with 100-ft, 50-ft, and 1:24k US Topo scales plus Inspector label/index presets), USGS 3DEP Shaded Relief, USGS Hillshade Multidirectional (XYZ 3DEP bare-earth multidirectional hillshade up to 1-meter LiDAR detail), Google Imagery (Satellite), Google Hybrid (Imagery + Labels), Google Labels (transparent overlay), USGS NAIP Orthoimagery, and OpenStreetMap Standard.',
          },
          {
            term: 'Automatic Blurry-Tile Recovery',
            detail:
              'Google tile requests are sharded across mt0–mt3 to prevent rate-limit drops, and failed/stalled tiles retry automatically with cache-busting. For dynamic USGS 3DEP ImageServer tile layers (including USGS Hillshade Multidirectional), TopoPress GIS inspects returned high-zoom tiles (z15+) for silent server-side fallbacks to coarse 10m/30m overviews and automatically re-fetches crisp 1m LiDAR tiles while keeping a prioritized request queue.',
          },
          {
            term: 'Custom XYZ / WMS / WMTS Layers',
            detail:
              'Inside the Online Catalog modal, add any custom XYZ URL template ({z}/{x}/{y}) or OGC WMS endpoint and layer name.',
          },
        ],
      },
    ],
  },
  {
    id: 'vector-digitizing',
    number: '03',
    title: 'Vector Digitizing & Vertex Editing',
    shortTitle: 'Digitizing & Vertices',
    category: 'Vector & Raster',
    subtitle:
      'Create points, lines, polygons, and exact rectangles/squares with vertex snapping, and refine existing geometry with vertex move, add, delete, and feature deletion tools.',
    sections: [
      {
        id: 'drawing-tools',
        heading: 'Drawing Points, Lines, Polygons & Rectangles',
        summary:
          'Create a new Scratch Layer (Layer -> New Scratch Polygon Layer) or select any existing vector layer, then activate a digitizing tool.',
        bulletPoints: [
          {
            term: 'Point (P)',
            detail: 'Click anywhere on the map to place a point feature with automatic elevation sampling.',
          },
          {
            term: 'LineString (E)',
            detail: 'Click consecutive vertices to sketch a polyline; double-click or press Enter to finish. Press Escape to cancel.',
          },
          {
            term: 'Polygon (G)',
            detail: 'Click perimeter vertices around the area; double-click to close the ring. Area and perimeter attributes are computed automatically.',
          },
          {
            term: 'Rectangle / Square (R)',
            detail:
              'Click-and-drag (or click two opposite corners) to draw an axis-aligned rectangle with live Width × Height and Area readout. Hold Shift at any time while drawing to lock a true 1:1 square in Web Mercator space.',
          },
          {
            term: 'Vertex Snapping (S)',
            detail:
              'Toggle the magnet icon (S) to snap cursor clicks to existing vertices across visible vector layers within the snap tolerance.',
          },
        ],
      },
      {
        id: 'vertex-and-feature-editing',
        heading: 'Selecting, Editing Vertices & Deleting Features',
        summary:
          'Modify individual vertices or remove selected features cleanly with full Undo / Redo history (Ctrl+Z / Ctrl+Y).',
        steps: [
          'Use Select (V) to click any point, line, or polygon feature (highlighted in yellow). Hold Shift while clicking to multi-select.',
          'Delete Selected Feature: Click the Trash icon in the toolbar (or press Delete / Backspace, or Edit -> Delete Selected Features) to remove all selected vector features.',
          'Move Vertex: Activate Move Vertex to drag any red square vertex handle on the selected feature to a new location (supports snapping).',
          'Add Vertex: Activate Add Vertex to display green "+" midpoint handles along every segment of the selected feature. Hover any edge to preview the exact insertion point and click to insert a new vertex.',
          'Delete Vertex: Activate Delete Vertex to display crimson "×" handles on vertices. Click any vertex handle to remove it (polygons preserve at least 3 unique vertices; lines preserve at least 2).',
          'Split Line: Click a LineString with the Scissors tool to split it into two separate line features at the clicked point.',
        ],
      },
    ],
  },
  {
    id: 'geoprocessing-buffers',
    number: '04',
    title: 'Geoprocessing & Exact Polygon Buffers',
    shortTitle: 'Buffers & Geoprocessing',
    category: 'Vector & Raster',
    subtitle:
      'Generate mathematically exact inside or outside polygon offsets with custom distances and output layers, plus clip, dissolve, simplify, and merge operations.',
    sections: [
      {
        id: 'exact-polygon-buffer',
        heading: 'Exact Polygon Offset Buffer Tool',
        summary:
          'Unlike approximate centroid-scaling buffers, TopoPress GIS computes exact perpendicular edge-offset intersections for every polygon vertex so every edge moves by the exact specified distance.',
        steps: [
          'Select one or more vector features (or select an active vector layer) and click Buffer in the toolbar (or Vector -> Buffer / Exact Polygon Offset...).',
          'In the Buffer popup dialog, choose Buffer Direction: Outside (Expand / Outward Offset) or Inside (Inset / Inward Offset).',
          'Enter the Buffer Distance in meters or feet (supports quick presets and unit conversion).',
          'Choose the Corner Join style (Exact Miter with spike-limit protection or Beveled corners) and whether to place results on a brand-new named layer or append to the current layer.',
          'Click Create Buffer to generate the offset geometry and inspect area/perimeter changes immediately.',
        ],
        svgDiagram: {
          id: 'polygon-offset',
          title: 'Exact Edge-Normal Polygon Offset Geometry',
          caption:
            'Each polygon edge e_i is shifted perpendicularly along its unit outward normal n_i by distance d (positive = Outside, negative = Inside). Adjacent shifted lines intersect analytically to locate exact offset vertices V\'_i.',
        },
        formulas: [
          {
            title: 'Analytical Edge-Offset Vertex Intersection',
            equation: "P'_i = (P_i + d · n_i) + t · u_i   where   t = [(Q - P) × u_{i-1}] / (u_i × u_{i-1})",
            secondaryEquations: [
              'Outward unit normal (CCW ring):  n_i = (dy / L, -dx / L)',
              'Miter length guard:  if ||P\'_i - V_i|| > miterLimit · |d|, bevel corner cleanly',
            ],
            description:
              'Coordinates are projected into local tangent-plane meters around the polygon centroid so east-west longitude distortion at mid-latitudes is eliminated before computing perpendicular offsets.',
            variables: [
              { symbol: 'd', meaning: 'Signed offset distance (+d for Outside, -d for Inside)', units: 'm' },
              { symbol: 'n_i', meaning: 'Unit outward normal perpendicular to edge i' },
              { symbol: 'u_i', meaning: 'Unit direction vector along edge i' },
              { symbol: "P'_i", meaning: 'Exact intersection vertex between adjacent offset edges' },
            ],
          },
        ],
      },
      {
        id: 'vector-ops',
        heading: 'Additional Vector Operations',
        summary: 'Clean, combine, and subset vector datasets from the Vector menu.',
        bulletPoints: [
          {
            term: 'Clip to Current View Extent',
            detail: 'Retains only features intersecting the current visible map viewport into a new clipped layer.',
          },
          {
            term: 'Dissolve by Attribute',
            detail: 'Groups features sharing an attribute value and combines their statistics.',
          },
          {
            term: 'Simplify Geometry (Douglas-Peucker)',
            detail: 'Reduces vertex count on dense GPS tracks or contours while preserving shape within a distance tolerance.',
          },
          {
            term: 'Merge Selected Features',
            detail: 'Combines multiple selected vector features into a unified geometry record.',
          },
        ],
      },
    ],
  },
  {
    id: 'raster-terrain-grids',
    number: '05',
    title: 'Raster Styling, Cropping & Elevation Grids',
    shortTitle: 'Rasters & Vector Grids',
    category: 'Vector & Raster',
    subtitle:
      'Crop any raster layer live in the map view, interpolate elevation grids from multi-layer 3D vectors with Global Mapper options, run raster math, and extract contours or profiles.',
    sections: [
      {
        id: 'crop-raster-live',
        heading: 'Live Raster Cropping by Polygon (Non-Destructive)',
        summary:
          'Clip any online basemap, GeoTIFF DEM, georeferenced RGB image, or MBTiles layer directly inside the 2D map view without needing to export.',
        steps: [
          'Open Raster -> Crop Raster Layer by Polygon... (or click Crop by Polygon inside the right-hand Inspector for any raster layer).',
          'Select the target raster layer to crop.',
          'Choose Crop Source: Selected Polygon feature, any Existing Vector Polygon Layer, or Draw Crop Polygon Directly in Map.',
          'Optionally enable Invert Mask to cut a hole inside the polygon instead of keeping the interior.',
          'Click Apply Crop to clip the raster live on the canvas. Remove or modify the crop mask at any time from the Inspector without losing source data.',
        ],
      },
      {
        id: 'vector-elevation-grid',
        heading: 'Create Elevation Grid from Multi-Layer 3D Vectors',
        summary:
          'Generate a true Float32 DEM elevation grid from contours, breaklines, spot elevations, and 3D polygons across one or multiple vector layers (modeled on Global Mapper’s Create Elevation Grid dialog).',
        steps: [
          'Open Terrain -> Create Elevation Grid from 3D Vectors... (or Raster menu).',
          'Check all vector layers containing elevation values (contours, points, lines, or polygons on different layers can be combined in a single grid).',
          'Select the Elevation Attribute Field (or automatic 3D Z coordinate extraction) and specify source elevation units (Feet or Meters).',
          'Configure Gridding Options: TIN (Delaunay Triangulation) or IDW, Grid Spacing (Manual X/Y spacing or Automatic), Tightness / No-Data Gap Distance (ignore triangles with long edges across void areas), Flatten 3D Area Features, and Elevation Clamp limits.',
          'Under Grid Bounds / Crop, optionally clip the generated DEM directly to a Selected Polygon, Polygon Layer, or Drawn Crop Polygon.',
          'Click Generate Elevation Grid to add the new shaded DEM layer to your map.',
        ],
      },
      {
        id: 'shaders-contours-profile',
        heading: 'Terrain Shaders, Raster Calculator, Contours & Profiles',
        summary: 'Analyze elevation surfaces visually and quantitatively.',
        bulletPoints: [
          {
            term: 'Real-Time Terrain Shaders',
            detail:
              'Switch any DEM layer between Multidirectional Hillshade, Hypsometric Relief Tint, Slope Gradient (degrees), Aspect Compass Orientation, and Stepped Elevation Bands with customizable sun azimuth, altitude, and Z-factor.',
          },
          {
            term: 'Raster Calculator',
            detail:
              'Evaluate cell-by-cell algebraic expressions across loaded DEM grids (e.g., (A - B) * 3.28084 or max(A, B)) to derive custom elevation or thickness surfaces.',
          },
          {
            term: '3DEP & DEM Contours (Ctrl+Shift+C)',
            detail:
              'Extract smooth, non-crossing vector contour lines (up to 5,000 exact levels) from loaded DEM layers or live USGS 3DEP 1m bare-earth DEM data over a viewport, drawn box, or crop polygon using Monotone Bicubic (PCHIP) Surface Refinement, CONREC 4-Triangle Marching Triangles, and Elevation-Band Streaming with a live progress bar and Cancel button. Defaults to a 5 ft contour interval, 5 ft custom DEM sampling resolution, Intermediate RGB(153,153,153) / Index RGB(101,101,101) colors, 25% Douglas-Peucker simplification with Topology-Safe Highwall Guard, and discarding closed contour loops shorter than 15 ft. Multi-LOD 2D canvas rendering keeps 1,500+ acre 1 ft contour layers smooth during pan/zoom.',
          },
          {
            term: 'Interactive Elevation Profile (L)',
            detail:
              'Draw a line across the map to inspect the cross-sectional elevation profile, grade %, cumulative ascent/descent, named profile points, and synchronized crosshair hover on the 2D canvas.',
          },
        ],
      },
    ],
  },
  {
    id: 'dem-compare',
    number: '06',
    title: 'DEM Compare & Background Calculations',
    shortTitle: 'DEM Compare & Math',
    category: 'Calculations & Modeling',
    subtitle:
      'Compare two or more elevation surfaces cell-by-cell to compute lowest/highest/mean surfaces, elevation difference maps, and exact earthwork cut-and-fill volumes.',
    sections: [
      {
        id: 'dem-compare-overview',
        heading: 'How Multi-DEM Terrain Comparison Works',
        summary:
          'Open DEM Compare from the toolbar (or Terrain -> Terrain Comparison) to align 2 to N GeoTIFF, ASCII Grid, XYZ, or generated elevation grids onto a common evaluation grid and synthesize a brand-new Float32 DEM.',
        illustration: {
          src: demCompareImg,
          alt: 'Isometric diagram showing two elevation DEM surfaces compared to produce a color-coded cut-and-fill elevation difference grid',
          caption:
            'Conceptual workflow: Input DEM A (e.g., Post-Excavation / As-Built) and Input DEM B (e.g., Original Ground) are resampled onto a unified output grid to generate a diverging Cut (red) and Fill (blue) surface.',
          figureNumber: 'Figure 6.1',
        },
        steps: [
          'Load two or more elevation grids (from active project DEM layers or by uploading local .tif, .asc, or .xyz files directly in the modal).',
          'Choose the Comparison Operation: Minimum Elevation, Maximum Elevation, Mean Elevation, Elevation Difference (Grid A − Grid B), or Elevation Range (Max − Min).',
          'Choose Spatial Extent: Union (combined footprint of all DEMs) or Intersection (strict overlap only), plus optional Crop to Polygon boundary.',
          'Select Resampling Method (Bilinear Interpolation or Nearest Neighbor), NoData Handling (Ignore NoData vs. Strict), and Output Resolution (Finest Input Spacing, Custom Ground Cell Size, or Custom Columns × Rows).',
          'Click Run Terrain Comparison to review statistics, winning-grid contribution percentages, and Cut/Fill/Net volumes, then add the resulting DEM to the map or export as 32-bit Float GeoTIFF (.tif) or ESRI ASCII (.asc).',
        ],
      },
      {
        id: 'dem-compare-resampling-math',
        heading: 'Background Math: Grid Alignment & Bilinear Resampling',
        summary:
          'Because input DEMs frequently have different resolutions, extents, or projections, TopoPress GIS projects all grids to a common coordinate frame and evaluates every output cell center (cx, cy) using pixel-center-aligned sampling.',
        svgDiagram: {
          id: 'bilinear-cell',
          title: 'Pixel-Center Aligned Bilinear Interpolation',
          caption:
            'Output cell center (cx, cy) maps to fractional grid indices (fc, fr). The four surrounding source cell centers z00, z10, z01, z11 are weighted by fractional offsets tx and ty.',
        },
        formulas: [
          {
            title: 'Bilinear Elevation Sampling at Output Cell Center',
            equation: 'z(cx, cy) = (1 - ty)[(1 - tx)·z00 + tx·z10] + ty[(1 - tx)·z01 + tx·z11]',
            secondaryEquations: [
              'Fractional source indices:  fc = u · cols - 0.5,   fr = v · rows - 0.5',
              'Normalized offsets:  tx = clamp(fc - floor(fc), 0, 1),   ty = clamp(fr - floor(fr), 0, 1)',
              'Edge NoData rule:  if some corners are NoData, re-normalize valid corner weights when Σw_valid ≥ 0.25; else output NaN',
            ],
            description:
              'Using pixel-center alignment (c + 0.5) / cols eliminates the half-pixel geographic shift common in naive raster resampling. Nearest-neighbor mode instead rounds (fc, fr) directly to the closest cell center without smoothing.',
            variables: [
              { symbol: 'u, v', meaning: 'Normalized [0..1] horizontal & north-to-south coordinates inside source DEM bounds' },
              { symbol: 'z00..z11', meaning: 'Elevation values at the 4 surrounding source cell centers', units: 'm' },
              { symbol: 'tx, ty', meaning: 'Fractional sub-cell interpolation weights in [0, 1]' },
            ],
          },
          {
            title: 'Multi-DEM Cell Operators (Per Output Cell i)',
            equation: 'Min: min_k(z_k)   |   Max: max_k(z_k)   |   Mean: (1/n) Σ z_k   |   Range: max_k(z_k) - min_k(z_k)',
            secondaryEquations: [
              'Difference Mode:  Δz_i = z_A(cx, cy) - z_B(cx, cy)',
              'Ignore NoData Mode:  evaluates over all valid inputs (n ≥ 1)',
              'Strict NoData Mode:  outputs NoData (NaN) if ANY input grid is NoData at cell i',
            ],
            description:
              'For Min and Max operations, TopoPress GIS also tracks which input DEM supplied the winning value at each valid cell to report exact coverage contribution percentages.',
            variables: [
              { symbol: 'z_k', meaning: 'Sampled elevation from input DEM k at cell center (cx, cy)', units: 'm' },
              { symbol: 'Δz_i', meaning: 'Signed elevation change (Positive = Fill/Gain, Negative = Cut/Excavation)', units: 'm' },
              { symbol: 'n', meaning: 'Count of input DEMs with finite (non-NoData) values at cell i' },
            ],
          },
        ],
      },
      {
        id: 'dem-compare-volume-math',
        heading: 'Background Math: Cut, Fill & Net Earthwork Volumes',
        summary:
          'When running Elevation Difference (Grid A − Grid B), every valid cell inside the extent (and inside any active crop polygon) is integrated as a vertical rectangular prism.',
        svgDiagram: {
          id: 'cutfill-prism',
          title: 'Cell-by-Cell Rectangular Prism Volume Integration',
          caption:
            'Each valid output cell has ground area A_cell = Δx · Δy. Cells where Grid A > Grid B accumulate Fill volume (+Δz · A_cell); cells where Grid A < Grid B accumulate Cut volume (|Δz| · A_cell).',
        },
        formulas: [
          {
            title: 'Cut, Fill & Net Volume Integration',
            equation: 'V_fill = Σ_(Δz > 0) (Δz_i · A_cell)     |     V_cut = Σ_(Δz < 0) (-Δz_i · A_cell)     |     V_net = V_fill - V_cut',
            secondaryEquations: [
              'Ground cell area:  A_cell = cellSizeX_m · cellSizeY_m',
              'Mid-latitude ground width:  width_m = (maxLon - minLon) · 111,320 · cos(midLat)',
              'Imperial conversion:  1 m³ = 1.30795062 yd³ (BCY)',
            ],
            description:
              'When a Crop Polygon is applied, cell centers are tested with an even-odd ray-casting point-in-polygon check (supporting interior holes) before evaluation, setting exterior cells to NaN so volumes reflect strictly the bounded pit or pad.',
            variables: [
              { symbol: 'A_cell', meaning: 'Ground footprint area of one output raster cell', units: 'm²' },
              { symbol: 'V_cut', meaning: 'Total excavated volume where Surface A lies below Surface B', units: 'm³ or yd³' },
              { symbol: 'V_fill', meaning: 'Total placed/embankment volume where Surface A lies above Surface B', units: 'm³ or yd³' },
              { symbol: 'V_net', meaning: 'Net material balance (positive = net fill, negative = net excavation)', units: 'm³ or yd³' },
            ],
            workedExample: {
              title: 'Worked Cut/Fill Example (Pre-Mine vs. Post-Mine Pit)',
              inputs: 'Output cell size = 2.0 m × 2.0 m (A_cell = 4.0 m²); 1,250 cells average Δz = -4.20 m (Cut); 300 cells average Δz = +1.50 m (Fill).',
              steps: [
                'V_cut  = 1,250 × 4.20 m × 4.0 m² = 21,000 m³ (× 1.30795 = 27,467 BCY)',
                'V_fill = 300 × 1.50 m × 4.0 m² = 1,800 m³ (× 1.30795 = 2,354 BCY)',
                'V_net  = 1,800 - 21,000 = -19,200 m³ (-25,113 BCY net excavation)',
              ],
              result: 'Cut: 27,467 BCY · Fill: 2,354 BCY · Net Balance: -25,113 BCY',
            },
          },
        ],
      },
    ],
  },
  {
    id: 'mining-geology',
    number: '07',
    title: 'Mining Geology & Drillhole Modeling',
    shortTitle: 'Mining Geology',
    category: 'Calculations & Modeling',
    subtitle:
      'Import exploration drillholes, validate stratigraphic logs, interpolate multi-seam structural and quality attribute grids (Ash, Sulfur, BTU, Thickness), and cut live stratigraphic cross-sections.',
    sections: [
      {
        id: 'drillhole-workflow',
        heading: 'Drillhole Manager, Strata Order & QA Validation',
        summary:
          'Open the Mining & Geology Workbench from the toolbar (Mining) or Mining menu. Start in the Drillholes tab to load your exploration data or explore the built-in Appalachian multi-seam sample dataset.',
        illustration: {
          src: miningStratigraphyImg,
          alt: 'Isometric geological block cutaway showing vertical exploration drillholes penetrating overburden and three dipping coal seams with an upper seam pinch-out',
          caption:
            'Multi-seam geological model: vertical drillholes sample collar elevation, seam roof/floor depths, interburden, pinch-outs, and seam quality assays (Ash %, Sulfur %, BTU/lb, Specific Gravity).',
          figureNumber: 'Figure 7.1',
        },
        steps: [
          'Import a single combined CSV/TXT or separate Collar + Interval/Assay files and map columns for Hole ID, Easting/Lon, Northing/Lat, Collar Elevation, Strata/Seam Name, From/To Depth (or Top/Bottom Elevation), Specific Gravity, and Quality columns (Ash, Sulfur, Moisture, Volatile, BTU).',
          'Specify the source CRS (e.g., EPSG:2284 VA State Plane, UTM, or WGS84) and vertical units (Feet or Meters). TopoPress GIS automatically projects collars to WGS84 and computes From/To depths and Top/Bottom elevations.',
          'Review the automated QA Validation log, which flags duplicate Hole IDs, invalid coordinates, missing collar elevations, negative thicknesses, overlapping depth intervals, and out-of-range percentage assays (<0% or >100%).',
          'Verify or adjust the top-to-bottom Stratigraphic Column order (auto-sorted by mean mid-depth) and click Add Collars to Map to visualize drillholes as a labeled point layer.',
        ],
      },
      {
        id: 'strata-interpolation-math',
        heading: 'Background Math: Geological Gridding Solvers',
        summary:
          'In the Strata & Quality Grids tab (modeled on Carlson StrataCalc), TopoPress GIS generates structural grids (Roof Elevation, Floor Elevation, Thickness, Overburden Depth, Interburden) and quality attribute grids (Ash %, Sulfur %, BTU, etc.) using your choice of four mathematical solvers.',
        svgDiagram: {
          id: 'strata-column',
          title: 'Multi-Seam Stratigraphic Geometry & Pinch-Out Enforcement',
          caption:
            'Each seam grid models Top (Roof), Bottom (Floor), Thickness (T = Top - Bottom), Overburden (Surface - Top), and Interburden (Upper Floor - Lower Roof). Non-crossing constraints prevent deeper roofs from rising above overlying seam floors.',
        },
        formulas: [
          {
            title: '1. Inverse Distance Weighting (IDW)',
            equation: 'z*(x, y) = [ Σ_i (w_i · z_i) ] / (Σ_i w_i)     where     w_i = 1 / d_i^p',
            secondaryEquations: [
              'Euclidean distance in local tangent meters:  d_i = sqrt((x - x_i)² + (y - y_i)²)',
              'Exact interpolator:  if d_i < 0.001 m, return z_i directly',
            ],
            description:
              'Fast, smooth, and bounded strictly between the minimum and maximum drillhole values. Higher power p (default p = 2) gives stronger influence to nearby drillholes.',
            variables: [
              { symbol: 'd_i', meaning: 'Horizontal distance from grid cell to drillhole i', units: 'm' },
              { symbol: 'p', meaning: 'Inverse distance power exponent (typically 1.5–3.0)' },
              { symbol: 'z_i', meaning: 'Observed seam elevation, thickness, or quality value at hole i' },
            ],
          },
          {
            title: '2. Delaunay Triangulation (TIN) Barycentric Interpolation',
            equation: 'z*(x, y) = λ_1·z_a + λ_2·z_b + λ_3·z_c     where     λ_1 + λ_2 + λ_3 = 1,  λ_k ≥ 0',
            secondaryEquations: [
              'λ_1 = [(y_b - y_c)(x - x_c) + (x_c - x_b)(y - y_c)] / det',
              'λ_2 = [(y_c - y_a)(x - x_c) + (x_a - x_c)(y - y_c)] / det,   λ_3 = 1 - λ_1 - λ_2',
            ],
            description:
              'Constructs a Delaunay triangulation over drillhole XY locations and linearly interpolates planar facets strictly inside the convex hull (cells outside the drillhole hull return NoData to prevent runaway extrapolation).',
            variables: [
              { symbol: 'λ_1, λ_2, λ_3', meaning: 'Barycentric area weights for enclosing triangle vertices A, B, C' },
              { symbol: 'det', meaning: 'Signed twice-area determinant of triangle ABC' },
            ],
          },
          {
            title: '3. Ordinary Kriging (Dual Spherical Variogram Formulation)',
            equation: 'γ(h) = C_0 + (C - C_0)·[ 1.5·(h/a) - 0.5·(h/a)³ ]   for 0 < h < a',
            secondaryEquations: [
              'Covariance function:  C(h) = C - γ(h)  for h < a,   C(h) = 0  for h ≥ a',
              'Dual Kriging system:  [ K  1 ; 1ᵀ  0 ] · [ α ; μ ] = [ z ; 0 ]   ⇒   z*(x, y) = Σ α_i·C(h_i) + μ',
            ],
            description:
              'Automatically estimates sample variance (sill C), 4% nugget C_0, and correlation range a = 0.65 · maxDist from the drillhole dataset, solving the unbiased minimum-variance linear estimator once via Gaussian elimination with partial pivoting so every grid cell evaluates in O(n).',
            variables: [
              { symbol: 'γ(h)', meaning: 'Spherical semivariogram value at lag distance h' },
              { symbol: 'C_0, C, a', meaning: 'Nugget variance, Sill variance, and Spatial correlation range', units: 'm' },
              { symbol: 'α_i, μ', meaning: 'Dual kriging weights and Lagrange multiplier enforcing unbiasedness' },
            ],
          },
          {
            title: '4. 2nd-Order Polynomial Trend Surface & Stratigraphic Integrity',
            equation: 'z*(nx, ny) = c_0 + c_1·nx + c_2·ny + c_3·nx² + c_4·nx·ny + c_5·ny²',
            secondaryEquations: [
              'Pinch-Out Modeling:  holes that penetrate below a seam without intersecting it inject thickness = 0 m',
              'Non-Crossing Enforcement:  Top_lower(i) = min(Top_lower(i), Bottom_upper(i)),   Bottom = Top - max(0, Thickness)',
            ],
            description:
              'Normalizes coordinates (nx, ny) and solves regularized normal equations (AᵀA + λI)c = Aᵀz to capture broad regional basin dip or anticline curvature. Pinch-Out Modeling and Non-Crossing Strata Enforcement ensure physically valid stacked geologic models.',
            variables: [
              { symbol: 'nx, ny', meaning: 'Centered, scale-normalized local coordinates in [-1, 1]' },
              { symbol: 'c_0..c_5', meaning: 'Least-squares quadratic trend coefficients' },
            ],
          },
        ],
      },
      {
        id: 'cross-sections',
        heading: 'Stratigraphic Cross-Sections & Fence Diagrams',
        summary:
          'Select two or more drillholes in sequence inside the Cross-Section tab to plot a true-scale vertical geologic fence diagram.',
        bulletPoints: [
          {
            term: 'Correlated Seam Polygons',
            detail:
              'Connects matching seams across adjacent drillholes, automatically tapering seams cleanly where a seam pinches out between holes.',
          },
          {
            term: 'Vertical Exaggeration & Assay Callouts',
            detail:
              'Adjust vertical exaggeration, display surface topography profile between collars, toggle seam thickness / Ash / Sulfur labels, and export the cross-section graphic as crisp PNG or SVG.',
          },
        ],
      },
    ],
  },
  {
    id: 'mining-reserves-planning',
    number: '08',
    title: 'Mining Reserves & Engineering Calculations',
    shortTitle: 'Reserves & Engineering',
    category: 'Calculations & Modeling',
    subtitle:
      'Complete reference for multi-seam reserve tonnage, stripping ratios, USGS confidence classification, surface pit/spoil geometry, underground Mark-Bieniawski pillar stability, production timing, and haul truck fleets.',
    sections: [
      {
        id: 'multi-seam-reserves',
        heading: 'Multi-Seam Reserves, Quality Blending & Stripping Ratios',
        summary:
          'In the Reserves tab, evaluate all selected seams top-to-bottom across the full basin or clipped inside a specific Lease / Pit polygon.',
        formulas: [
          {
            title: 'In-Place, Run-of-Mine (ROM) & Clean Recoverable Tonnage',
            equation: 'T_clean = V_seam · SG · (R / 100) · (1 + D / 100) · (Y / 100)',
            secondaryEquations: [
              'In-Place Volume (minable cells where thickness ≥ cutoff):  V_seam = Σ (t_i · A_cell)   [m³]',
              'In-Place Metric Tonnes:  T_in-place = V_seam · SG     (Short Tons = T_in-place × 1.1023113)',
              'ROM Tonnes:  T_ROM = T_in-place · (R / 100) · (1 + D / 100)',
              'Clean Saleable Tonnes:  T_clean = T_ROM · (Y / 100)',
            ],
            description:
              'Only grid cells inside the boundary polygon whose interpolated seam thickness meets or exceeds the seam’s Minimum Cutoff Thickness contribute to minable area and tonnage.',
            variables: [
              { symbol: 't_i', meaning: 'Interpolated seam thickness at minable cell i', units: 'm' },
              { symbol: 'SG', meaning: 'In-situ Specific Gravity (density in t/m³; typical coal = 1.30–1.40)', units: 't/m³' },
              { symbol: 'R, D, Y', meaning: 'Mining Recovery %, Out-of-Seam Dilution %, and Prep Plant Wash Yield %', units: '%' },
            ],
            workedExample: {
              title: 'Worked Multi-Seam Tonnage & Strip Ratio Example',
              inputs: 'Area = 40 acres (161,874 m²), Avg Seam Thickness = 4.5 ft (1.3716 m), SG = 1.35, Recovery = 88%, Dilution = 5%, Wash Yield = 80%, Avg Overburden = 55 ft (16.764 m).',
              steps: [
                'V_seam = 161,874 × 1.3716 = 222,027 m³',
                'In-Place = 222,027 × 1.35 = 299,736 t  (= 330,402 short tons)',
                'ROM = 330,402 × 0.88 × 1.05 = 305,292 short tons',
                'Clean Recoverable = 305,292 × 0.80 = 244,233 short tons',
                'Overburden = 161,874 × 16.764 = 2,713,656 m³ × 1.30795 = 3,549,328 BCY',
                'Stripping Ratio = 3,549,328 BCY / 244,233 st = 14.53 BCY / short ton',
              ],
              result: '244,233 Clean Short Tons · 3,549,328 BCY Waste · 14.53:1 BCY/st',
            },
          },
          {
            title: 'Thickness-Weighted Quality, Incremental vs. Cumulative Strip Ratio & USGS Confidence',
            equation: 'Q_seam = [ Σ_i (q_i · t_i) ] / (Σ_i t_i)     |     Q_blend = [ Σ_s (T_clean,s · Q_seam,s) ] / (Σ_s T_clean,s)',
            secondaryEquations: [
              'Incremental Overburden (top seam):  W_inc,i = max(0, Surface_i - Top_1,i) · A_cell',
              'Incremental Interburden (deeper seam k):  W_inc,i = max(0, Floor_(k-1),i - Top_k,i) · A_cell',
              'Incremental SR = W_inc / T_clean,k     |     Cumulative SR = (Σ_(j≤k) W_inc,j) / (Σ_(j≤k) T_clean,j)',
              'USGS Confidence Radii (nearest seam drillhole):  Measured ≤ 0.25 mi (402.3 m) · Indicated ≤ 0.75 mi (1,207 m) · Inferred > 0.75 mi',
            ],
            description:
              'Quality attributes (Ash %, Sulfur %, BTU/lb) are weighted by seam thickness at every grid cell so thicker portions dominate the seam average, then blended across multiple seams by clean tonnage. Interburden between seams is tracked sequentially downward so waste is never double-counted.',
            variables: [
              { symbol: 'q_i, t_i', meaning: 'Interpolated quality value and seam thickness at cell i' },
              { symbol: 'W_inc', meaning: 'Incremental waste directly above seam k (overburden or interburden)', units: 'BCY or BCM' },
              { symbol: 'SR', meaning: 'Stripping ratio of bank waste volume per unit clean coal/ore', units: 'BCY/st or BCM/t' },
            ],
          },
        ],
      },
      {
        id: 'surface-pit-spoil',
        heading: 'Surface Pit, Highwall Bench & Spoil Swell Geometry',
        summary:
          'Design benched open pits and estimate bank waste, swollen loose spoil volume, pit floor ore tonnage, and spoil pile height in the Mine Planning tab.',
        illustration: {
          src: surfacePitImg,
          alt: 'Isometric cutaway diagram of a benched open-pit surface mine with highwall safety berms, haul ramp, pit-floor coal seam, and loose spoil dump',
          caption:
            'Open-pit highwall geometry: bench height, face angle, and safety catch berms control overall pit slope and horizontal setback, narrowing the exposed seam footprint on the pit floor.',
          figureNumber: 'Figure 8.1',
        },
        svgDiagram: {
          id: 'pit-frustum',
          title: 'Highwall Bench Setback & Pit Frustum Cross-Section',
          caption:
            'Horizontal setback S = H / tan(θ) + (N_benches - 1) · W_berm shrinks the pit perimeter inward from A_top to A_bot. Excavation volume uses the exact frustum prism equation.',
        },
        formulas: [
          {
            title: 'Highwall Slope, Pit Frustum Volume & Spoil Swell',
            equation: 'V_pit = (H / 3) · [ A_top + A_bot + sqrt(A_top · A_bot) ]',
            secondaryEquations: [
              'Bench count:  N_b = ceil(H / H_bench)',
              'Horizontal setback:  S = H / tan(θ_face) + max(0, N_b - 1) · W_berm',
              'Overall highwall slope:  θ_overall = atan(H / S)',
              'Bottom pit area (equiv. square):  A_bot = max(0, sqrt(A_top) - 2·S)²',
              'Bank overburden:  V_bank = max(0, V_pit - A_bot · t_seam)',
              'Loose spoil volume:  V_loose = V_bank · (1 + Swell% / 100)',
            ],
            description:
              'As pit depth increases or safety berms widen, horizontal setback S reduces the minable bottom area A_bot and increases the pit stripping ratio automatically.',
            variables: [
              { symbol: 'H, H_bench, W_berm', meaning: 'Total pit depth, single bench height, and catch berm width', units: 'm or ft' },
              { symbol: 'θ_face, θ_overall', meaning: 'Individual bench face angle and composite overall pit wall slope', units: 'deg' },
              { symbol: 'A_top, A_bot', meaning: 'Top crest area and pit floor area', units: 'm² or ft²' },
              { symbol: 'Swell%', meaning: 'Rock expansion factor from Bank to Loose cubic yards (typically 20–35%)', units: '%' },
            ],
          },
        ],
      },
      {
        id: 'underground-pillars',
        heading: 'Underground Room-and-Pillar & Mark-Bieniawski Stability',
        summary:
          'Evaluate room-and-pillar extraction ratio, tributary vertical roof load, pillar strength, safety factor, and recoverable panel tonnage.',
        illustration: {
          src: undergroundPillarsImg,
          alt: 'Isometric cutaway of an underground room-and-pillar mine showing rectangular support pillars and entries beneath overburden rock strata',
          caption:
            'Underground room-and-pillar layout: solid pillars (Wp × Lp) support the entire overburden column over each center-to-center tributary cell (Cx × Cy).',
          figureNumber: 'Figure 8.2',
        },
        svgDiagram: {
          id: 'pillar-plan',
          title: 'Plan-View Tributary Cell & Solid Pillar Dimensions',
          caption:
            'Solid pillar width Wp = Cx - We and length Lp = Cy - We carry the vertical stress of the full tributary footprint Cx × Cy.',
        },
        formulas: [
          {
            title: 'Extraction Ratio, Tributary Stress & Mark-Bieniawski Pillar Strength',
            equation: 'SF = S_p / σ_p     where     S_p = S_1 · [ 0.64 + 0.54·(W_p / H) - 0.18·(W_p² / (H · L_p)) ]',
            secondaryEquations: [
              'Solid pillar dimensions:  W_p = C_x - W_e,   L_p = C_y - W_e',
              'Area extraction ratio:  e = 1 - (W_p · L_p) / (C_x · C_y)',
              'Vertical virgin stress:  σ_v = (γ_ob / 144) · Depth_ft   (default 158.4 pcf ⇒ 1.10 psi/ft)',
              'Tributary pillar stress:  σ_p = σ_v / (1 - e)',
              'Stability rating:  SF ≥ 1.50 Stable  ·  1.20 ≤ SF < 1.50 Marginal  ·  SF < 1.20 Unstable',
            ],
            description:
              'Implements the industry-standard NIOSH / Mark-Bieniawski rectangular pillar strength formula (using in-situ coal strength S_1 = 900 psi default) paired with Tributary Area vertical stress.',
            variables: [
              { symbol: 'C_x, C_y, W_e', meaning: 'Entry/crosscut center spacings and entry width', units: 'ft' },
              { symbol: 'W_p, L_p, H', meaning: 'Solid pillar minimum width, length, and mining height', units: 'ft' },
              { symbol: 'S_1', meaning: 'In-situ coal/ore strength constant (default 900 psi)', units: 'psi' },
              { symbol: 'SF', meaning: 'Pillar Safety Factor (Strength / Applied Tributary Stress)' },
            ],
            workedExample: {
              title: 'Worked Underground Pillar Stability Example',
              inputs: 'Overburden = 600 ft, Mining Height H = 6 ft, Entry Width We = 20 ft, Centers = 70 ft × 80 ft, S1 = 900 psi.',
              steps: [
                'Solid Pillar:  Wp = 70 - 20 = 50 ft,   Lp = 80 - 20 = 60 ft',
                'Extraction Ratio:  e = 1 - (50 × 60) / (70 × 80) = 1 - 3,000 / 5,600 = 46.43%',
                'Tributary Stress:  σ_p = (1.10 × 600) / (1 - 0.4643) = 660 / 0.5357 = 1,232 psi',
                'Mark-Bieniawski Strength:  Sp = 900 × [0.64 + 0.54·(50/6) - 0.18·(2500/(6×60))] = 900 × 3.89 = 3,501 psi',
                'Safety Factor:  SF = 3,501 / 1,232 = 2.84  (Stable)',
              ],
              result: 'Extraction: 46.4% · Stress: 1,232 psi · Strength: 3,501 psi · SF: 2.84 (Stable)',
            },
          },
        ],
      },
      {
        id: 'timing-and-haul',
        heading: 'Pit Production Timing Schedule & Haul Cycle Calculator',
        summary:
          'Sequence mining blocks into a Gantt timeline and size haul truck fleets based on haul distance, grade, rolling resistance, and target hourly production.',
        formulas: [
          {
            title: 'Block Mining Duration & Monthly Operating Hours',
            equation: 'Duration_months = max(OB_bcy / (R_ob / f_diff),  Ore_st / (R_ore / f_diff)) / H_month',
            secondaryEquations: [
              'Effective monthly operating hours:  H_month = Shifts/day × Hrs/shift × Days/month × (Availability% / 100)',
              'Governing bottleneck:  each block is paced by whichever takes longer — waste stripping or ore loading',
            ],
            description:
              'Sequentially accumulates start/end months across pit blocks, reporting monthly tonnage, strip ratio, and quality blend per phase.',
            variables: [
              { symbol: 'R_ob, R_ore', meaning: 'Fleet overburden stripping rate (BCY/hr) and ore loading cap (st/hr)' },
              { symbol: 'f_diff', meaning: 'Block difficulty factor (1.0 = normal, 1.2 = 20% slower digging)' },
              { symbol: 'H_month', meaning: 'Effective scheduled equipment hours per calendar month', units: 'hr/mo' },
            ],
          },
          {
            title: 'Haul Truck Cycle Time, Fleet Sizing & Cost per Ton',
            equation: 'T_cycle = (D_km / V_loaded,eff)·60 + (D_km / V_empty)·60 + T_load + T_dump',
            secondaryEquations: [
              'Effective total grade:  G_eff = Grade% + RollingResistance%',
              'Loaded grade speed factor:  k_grade = max(0.35,  1 - max(0, G_eff - 4) · 0.045)',
              'Trucks required:  N_trucks = ceil( Target_tph / ((60 / T_cycle) · Payload_st) )',
              'Unit haulage cost:  $/ton = (N_trucks · Cost_per_truck_hr) / Target_tph',
            ],
            description:
              'Accounts for loaded rimpull slowdown on combined haul road grade plus rolling resistance above 4%, computing cycle minutes, hourly productivity per truck, required truck count, and haulage cost per short ton.',
            variables: [
              { symbol: 'D_km', meaning: 'One-way haul road distance', units: 'km' },
              { symbol: 'V_loaded,eff', meaning: 'Grade-derated loaded truck travel speed', units: 'km/h' },
              { symbol: 'T_load, T_dump', meaning: 'Loading time and spotting/dumping time per cycle', units: 'min' },
              { symbol: 'N_trucks', meaning: 'Minimum haul trucks required to sustain target hourly production' },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'export-print-web',
    number: '09',
    title: 'Exporting, Print Composer & Web Viewer',
    shortTitle: 'Export & Web Viewer',
    category: 'Output & Reference',
    subtitle:
      'Export uncapped high-resolution georeferenced imagery, full-pyramid MBTiles, CAD/GIS deliverables, print-ready cartographic PDFs, and shareable Dropbox web maps.',
    sections: [
      {
        id: 'raster-mbtiles-export',
        heading: 'Uncapped JPG + JGW Imagery & Full-Pyramid MBTiles 1.3',
        summary:
          'Generate production-scale imagery and offline mobile map packages without artificial low caps.',
        bulletPoints: [
          {
            term: 'High-Resolution JPG + JGW (World File)',
            detail:
              'Choose Custom Resolution (Ground Sample Distance or Pixel Dimensions) up to the JPEG format maximum (65,500 px per axis using streaming strip/tiled encoding). Outputs a paired .jpg and .jgw affine world file plus .prj projection file that aligns accurately in Global Mapper, Civil 3D, AutoCAD, and QGIS.',
          },
          {
            term: 'Verified Uncapped MBTiles 1.3 Archives (.mbtiles)',
            detail:
              'Export multi-zoom SQLite tile pyramids across the full MBTiles 1.3 Web Mercator zoom range (z0–z22) with no 600-tile cap. Every underlying XYZ, dynamic 3DEP ImageServer (USGS Hillshade Multidirectional), WMS, and local MBTiles source tile is strictly awaited, decoded, pinned against cache eviction, and retried (including 1m blurry-tile quality self-healing and parent-zoom fallback on 404s) so multi-layer composites never pack blank or blurry uncached tiles. Includes adaptive 4×4 chunks for dynamic ImageServer/WMS layers, exact crop-polygon tile skipping, over-zoom basemap detection with one-click native zoom matching, live packed-MB / verified-tile / speed / ETA readouts, active Cancel Export, and optional automatic ~480 MB multi-part .mbtiles splitting for >750 MB browser exports.',
          },
          {
            term: 'Vector, CAD & 3D Exports',
            detail:
              'Export GeoJSON, KML/KMZ, GeoPackage (.gpkg), streaming chunked AutoCAD R12 DXF (.dxf with live progress bar, multi-million-vertex large-area support, 3D elevations, contour elevation labels off by default for both Export Dialog and quick DXF export with an optional toggle to turn them on, and strict <=31-character CAD layer names verified for Autodesk DWG TrueView, AutoCAD, Civil 3D, and Carlson), 32-bit Float GeoTIFF (.tif), ESRI ASCII Grid (.asc), and I3S Scene Layer Package (.slpk).',
          },
        ],
      },
      {
        id: 'print-and-web-viewer',
        heading: 'Print Composer & GitHub Pages Dropbox Web Viewer',
        summary: 'Deliver static PDF maps or interactive shareable web projects.',
        bulletPoints: [
          {
            term: 'Quick Map Layout / Print Composer (Ctrl+P)',
            detail:
              'Configure paper size, orientation, DPI, map title, subtitle, legend, scale bar, north arrow, and graticule, then print or save directly as a crisp vector-annotated PDF.',
          },
          {
            term: 'Save Project for Web & Dropbox Viewer',
            detail:
              'Export a compact project manifest linking layers hosted on Dropbox or cloud storage, and preview the standalone responsive viewer directly inside TopoPress GIS.',
          },
        ],
      },
    ],
  },
  {
    id: 'shortcuts-reference',
    number: '10',
    title: 'Keyboard Shortcuts & Manual History',
    shortTitle: 'Shortcuts & Updates',
    category: 'Output & Reference',
    subtitle:
      'Quick-reference keyboard bindings for rapid digitizing and navigation, plus the living manual revision log.',
    sections: [
      {
        id: 'keyboard-shortcuts',
        heading: 'Keyboard Shortcuts Reference',
        summary: 'All global shortcuts are active whenever focus is not inside a text input field.',
        table: {
          headers: ['Shortcut', 'Action', 'Category'],
          rows: [
            ['F1', 'Open TopoPress GIS Help Manual & Calculations Guide', 'Help'],
            ['H', 'Pan Map Tool (or hold Middle Mouse Button anytime)', 'Navigation'],
            ['V', 'Select Feature Tool (Shift+Click for multi-select)', 'Selection'],
            ['I', 'Identify Feature Attributes', 'Inspection'],
            ['F', 'Zoom to Full Project Extent', 'Navigation'],
            ['2 / 3', 'Switch to 2D Map View / 3D Terrain View', 'Viewport'],
            ['P', 'Digitize Point', 'Vector Editing'],
            ['E', 'Digitize LineString', 'Vector Editing'],
            ['G', 'Digitize Polygon', 'Vector Editing'],
            ['R', 'Digitize Rectangle (hold Shift for exact 1:1 Square)', 'Vector Editing'],
            ['S', 'Toggle Vertex Snapping', 'Vector Editing'],
            ['Delete / Backspace', 'Delete Selected Vector Features', 'Vector Editing'],
            ['Escape', 'Cancel Active Sketch or Close Modal', 'General'],
            ['M / Shift+M', 'Measure Distance / Measure Area', 'Measurement'],
            ['L', 'Terrain Elevation Profile Tool', 'Terrain'],
            ['Ctrl+Shift+C', 'Open Contour Generator (DEM & 3DEP)', 'Terrain'],
            ['Ctrl+Z / Ctrl+Y', 'Undo / Redo Layer & Geometry Changes', 'Edit'],
            ['Ctrl+P', 'Open Quick Map Layout / Print Composer', 'Export'],
            ['Ctrl+,', 'Open Preferences, CRS & Settings', 'Settings'],
          ],
        },
      },
    ],
  },
];

/** Generate a clean Markdown export of the entire Help Manual for offline reading or archiving */
export function buildManualMarkdown(): string {
  const lines: string[] = [
    '# TopoPress GIS — User Manual & Engineering Calculations Guide',
    '',
    `> Living documentation · Last updated: ${MANUAL_LAST_UPDATED}`,
    '',
    '## Table of Contents',
    ...HELP_MANUAL_CHAPTERS.map((ch) => `- [${ch.number}. ${ch.title}](#${ch.id})`),
    '',
  ];

  for (const ch of HELP_MANUAL_CHAPTERS) {
    lines.push(`---`, '', `<a id="${ch.id}"></a>`, `## ${ch.number}. ${ch.title}`, '', ch.subtitle, '');
    for (const sec of ch.sections) {
      lines.push(`### ${sec.heading}`, '', sec.summary, '');
      if (sec.paragraphs) {
        for (const p of sec.paragraphs) lines.push(p, '');
      }
      if (sec.steps) {
        sec.steps.forEach((st, idx) => lines.push(`${idx + 1}. ${st}`));
        lines.push('');
      }
      if (sec.bulletPoints) {
        for (const bp of sec.bulletPoints) {
          lines.push(`- **${bp.term}**: ${bp.detail}`);
        }
        lines.push('');
      }
      if (sec.formulas) {
        for (const f of sec.formulas) {
          lines.push(`#### ${f.title}`, '', '```text', f.equation);
          if (f.secondaryEquations) {
            for (const eq of f.secondaryEquations) lines.push(eq);
          }
          lines.push('```', '', f.description, '');
          lines.push('| Symbol | Meaning | Units |', '| :--- | :--- | :--- |');
          for (const v of f.variables) {
            lines.push(`| \`${v.symbol}\` | ${v.meaning} | ${v.units ?? '—'} |`);
          }
          lines.push('');
          if (f.workedExample) {
            lines.push(`**${f.workedExample.title}**`, '', `Inputs: ${f.workedExample.inputs}`, '');
            for (const s of f.workedExample.steps) lines.push(`- \`${s}\``);
            lines.push('', `**Result:** ${f.workedExample.result}`, '');
          }
        }
      }
      if (sec.table) {
        lines.push(`| ${sec.table.headers.join(' | ')} |`);
        lines.push(`| ${sec.table.headers.map(() => ':---').join(' | ')} |`);
        for (const r of sec.table.rows) {
          lines.push(`| ${r.join(' | ')} |`);
        }
        lines.push('');
      }
      if (sec.tip) {
        lines.push(`> **Tip:** ${sec.tip}`, '');
      }
    }
  }

  lines.push('---', '', '## Manual Revision History', '');
  for (const entry of MANUAL_CHANGELOG) {
    lines.push(`- **${entry.date}**: ${entry.summary}`);
  }
  lines.push('');

  return lines.join('\n');
}
