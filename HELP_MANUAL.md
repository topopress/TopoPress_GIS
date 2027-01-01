# TopoPress GIS — User Manual & Engineering Reference

> **Living Document Notice:** This manual mirrors the interactive in-app **Help Manual** (`Help → User Manual & Reference Guide` or press `F1`). Whenever new features, algorithms, or tools are added to TopoPress GIS, update **both** `src/gis/helpManualData.ts` (including `MANUAL_CHANGELOG`) and this `/HELP_MANUAL.md` file together so documentation stays synchronized with the software.

---

## Table of Contents

1. [Getting Started & Workspace Layout](#01-getting-started--workspace-layout)
2. [Importing Data & Online Basemaps](#02-importing-data--online-basemaps)
3. [Vector Digitizing & Vertex Editing](#03-vector-digitizing--vertex-editing)
4. [Geoprocessing & Exact Polygon Buffers](#04-geoprocessing--exact-polygon-buffers)
5. [Raster Styling, Cropping & Elevation Grids](#05-raster-styling-cropping--elevation-grids)
6. [DEM Compare & Background Calculations](#06-dem-compare--background-calculations)
7. [Mining Geology & Drillhole Modeling](#07-mining-geology--drillhole-modeling)
8. [Mining Reserves & Engineering Calculations](#08-mining-reserves--engineering-calculations)
9. [Exporting, Print Composer & Web Viewer](#09-exporting-print-composer--web-viewer)
10. [Keyboard Shortcuts & Revision Log](#10-keyboard-shortcuts--revision-log)

---

## 01. Getting Started & Workspace Layout

TopoPress GIS is a browser-based geospatial, terrain modeling, and mine engineering workspace designed around a single-viewport map canvas with collapsible panels.

### Workspace Regions
- **Top Menu Bar:** Organized into `File`, `Edit`, `View`, `Layer`, `Vector`, `Raster`, `Terrain`, `Mining`, `Export`, `Tools`, `Settings`, and `Help`. Also displays the project name and Dark/Light theme switcher.
- **Primary Toolbar:** Quick access to Import, Online Layers, Print, Export, Web Viewer, navigation and digitizing tools, vertex editing, snapping, undo/redo, measurement, Terrain Profile, 3DEP Contours, DEM Compare, Mining Workbench, Buffer, 2D/Split/3D view switch, and the Help Manual (`F1`).
- **Layers Panel (Left):** Drag-and-drop layer ordering, visibility toggles, opacity slider, blend mode selector (`Normal`, `Multiply`, `Screen`, `Overlay`, `Darken`, `Lighten`), layer filtering, and context menus (Zoom to Layer, Properties, Export, Duplicate, Remove).
- **Map Viewport (Center):** Hardware-accelerated 2D canvas, split-screen 2D/3D comparison, and interactive 3D terrain viewer with vertical exaggeration and hillshade lighting.
- **Inspector Panel (Right):** Shows symbology, vector attributes, raster ramps/hillshade, label rules, and coordinate reference system (CRS) settings for the active layer or selected feature.
- **Status Bar (Bottom):** Live cursor coordinates in the selected display CRS, sampled elevation (from active DEM or USGS 3DEP), current zoom level, map scale, and active projection badge.

### Coordinate Reference Systems (CRS)
- Internal map display operates in Web Mercator (`EPSG:3857`) with geodesic calculations on WGS 84 (`EPSG:4326`).
- Supports custom project display projections including WGS 84 Lat/Lon, UTM zones, and US State Plane feet/meters (e.g., Virginia South `EPSG:2284`, West Virginia, Kentucky, Pennsylvania, etc.).
- Switching display CRS reprojects coordinate readouts, grid overlays, and measurement units seamlessly without mutating source layer geometry.

---

## 02. Importing Data & Online Basemaps

### Supported Local File Formats
- **Vector Formats:** GeoJSON (`.geojson`, `.json`), Shapefile (`.zip` or `.shp` + `.dbf` + `.prj`), KML / KMZ (`.kml`, `.kmz`), GPX (`.gpx`), DXF (`.dxf`), and delimited coordinate tables (`.csv`, `.tsv`, `.txt`).
- **Raster & Elevation Formats:** GeoTIFF / Cloud-Optimized GeoTIFF (`.tif`, `.tiff`), Esri ASCII Grid (`.asc`), Surfer Grid (`.grd`), and georeferenced imagery with world files (`.png`/`.jpg` + `.pgw`/`.jgw`).
- **Mining Drillhole Data:** Structured collar, survey, lithology/seam picks, and assay quality CSV files imported directly inside the **Mining Workbench** (`Mining → Geology & Drillhole Modeling`).

### Online Basemaps & Elevation Services
Open `Online` from the toolbar or `Layer → Add Online Layer` to browse built-in services:
- **Imagery & Hybrid:** Google Satellite Imagery, Google Hybrid (Imagery + Labels), Google Labels Only, Esri World Imagery, NAIP Aerial Imagery.
- **Topographic & Reference:** USGS US Topo (The National Map), OpenStreetMap, OpenTopoMap, USGS Hydrography & Shaded Relief.
- **High-Resolution Elevation (WMS):** USGS 3DEP 1m Elevation WMS and Hillshade services.
- **Custom Sources:** Add any XYZ tile URL (`{z}/{x}/{y}`), WMTS, or WMS endpoint with custom attribution and zoom bounds.

### Self-Healing Online Tile Quality (USGS 3DEP WMS)
High-resolution WMS services such as USGS 3DEP 1m intermittently return HTTP `200 OK` images containing coarse 10m/30m fallback tiles or pixelated sub-patches under heavy load. TopoPress GIS automatically inspects decoded WMS tiles for coarse blockiness and queues prioritized cache-busted retries (`MAX_QUALITY_RETRIES = 5`, concurrency cap `6`) so blurry tiles self-heal without manual cache clearing.

---

## 03. Vector Digitizing & Vertex Editing

### Drawing Tools
- **Point Tool:** Click anywhere on the map to place a point feature on the active vector layer (or automatically create a new sketch layer).
- **LineString Tool:** Click to add vertices; double-click or press `Enter` to finish. Press `Backspace` to remove the last vertex while sketching.
- **Polygon Tool:** Click to trace the perimeter; double-click or press `Enter` to close the ring.
- **Rectangle / Square Tool:** Click and drag to draw an axis-aligned rectangle. **Hold `Shift`** while dragging to constrain the geometry to a **perfect square** in ground space.

### Selection & Vertex Editing
- **Select Feature:** Click any vector feature to highlight it and inspect or edit its attributes in the right Inspector panel.
- **Delete Selected Feature:** Click the Delete Feature toolbar button or press `Delete` / `Backspace` when a feature is selected to remove it cleanly (undoable with `Ctrl+Z`).
- **Move Vertex:** Drag existing vertex handles to reshape a line or polygon.
- **Add Vertex Tool:** Click directly on any segment edge of a selected line or polygon to insert a new vertex at the exact projected point along that edge.
- **Delete Vertex Tool:** Click any vertex handle on a selected feature to remove it (preserving valid minimum vertex counts: ≥ 2 for lines, ≥ 3 unique vertices for polygons).
- **Snapping:** Toggle the magnet icon (`Snapping`) to snap cursor vertices to existing vertices and edges within screen tolerance.

---

## 04. Geoprocessing & Exact Polygon Buffers

### Exact Polygon Vertex Offset (Buffer Tool)
Access via **Toolbar → Buffer** or **Vector → Buffer / Exact Offset**. Unlike approximate curved-arc buffers that round corners and drift from engineering setbacks, TopoPress GIS computes an **exact geometric edge-offset miter** at every polygon vertex.

#### Background Formula: Exact Miter Offset
For each polygon vertex $P_i$ with incoming unit edge vector $\hat{e}_1$ and outgoing unit edge vector $\hat{e}_2$, let $\hat{n}_1$ and $\hat{n}_2$ be the unit outward normals (flipped inward for negative/inside offsets):

$$P_i' = P_i + \frac{d}{\frac{1 + \hat{n}_1 \cdot \hat{n}_2}{2}} \cdot \frac{\hat{n}_1 + \hat{n}_2}{2}$$

- **Signed Distance ($d$):** Positive (`Outside`) expands the polygon outward; negative (`Inside`) shrinks the polygon inward (e.g., highwall setbacks, barrier pillars, permit buffers).
- **Miter Clamp:** Extreme acute spikes are miter-clamped cleanly to prevent self-intersecting spikes.
- **Output Options:** Configure **Direction** (`Outside` or `Inside`), **Distance** (feet, meters, miles, or kilometers), and toggle **Place result on a new layer** with a custom layer name.

### Additional Vector Geoprocessing
- **Measure Distance & Area:** Geodesic path length, bearing, and polygon area (acres, hectares, sq ft, sq m).
- **Simplify / Smooth:** Douglas-Peucker generalization and Chaikin corner smoothing.
- **Clip / Dissolve / Centroids:** Spatial overlay operations generating clean derived vector layers.

---

## 05. Raster Styling, Cropping & Elevation Grids

### Raster Symbology & Hillshade
- **Color Ramps:** Terrain Hypsometric, Viridis, Magma, Grayscale, Bathymetric, Slope, Aspect, and Diverging Cut/Fill ramps.
- **Live Hillshade:** Real-time Horn 3×3 gradient shaded relief with adjustable solar azimuth, altitude angle, and Z-factor vertical exaggeration.
- **Stretch Controls:** Min/Max, 2%–98% Percentile, Standard Deviation, or manual clamp bounds.

### In-Map Raster Cropping (No Export Required)
Open **Raster → Crop Raster by Polygon**:
1. Choose any loaded raster or elevation grid layer.
2. Select **Use Selected Polygon** (from any vector layer) or **Draw Polygon in Map** to sketch a clip boundary directly on the canvas.
3. Click **Apply Crop** — the cropped raster is masked cleanly outside the polygon (NoData transparency) and added directly to the map workspace immediately without exporting to disk.

### Create Elevation Grid from Vector Objects (Global Mapper Style)
Open **Terrain → Create Elevation Grid from Vectors**:
- **Multi-Layer Selection:** Check any combination of vector layers (3D points, spot elevations, contour lines, breaklines, drillhole collars) even when they reside on separate layers.
- **Elevation Attribute Selection:** Auto-detect Z-coordinates or pick a numeric elevation attribute field (`ELEV`, `Z`, `CONTOUR`, `ALTITUDE`) with unit conversion (feet/meters).
- **Gridding Parameters:** Configurable grid spacing (manual X/Y cell size or automatic resolution), triangulation/TIN vs IDW interpolation, no-data distance tightness, and gap filling.
- **Crop to Polygon:** Restrict the generated elevation grid strictly to a selected polygon layer/feature boundary.

---

## 06. DEM Compare & Background Calculations

Open **Toolbar → DEM Compare** or **Terrain → Compare DEMs & Cut/Fill Volume** to compare two or more elevation grids (for example, Pre-Mining topography vs. Post-Mining pit survey, or multi-epoch drone/LiDAR flights).

![Multi-DEM Comparison & Cut-and-Fill Elevation Difference Map](src/assets/images/manual_dem_compare_cutfill_1798817965429.jpg)

### Step-by-Step Workflow
1. **Select Input DEMs:** Check 2 or more raster elevation layers. Designate a **Baseline (Before)** surface and **Comparison (After)** surface for signed Cut/Fill analysis.
2. **Choose Comparison Mode:**
   - **Elevation Difference (`After − Before`):** Produces a signed difference grid where negative values represent excavation (**Cut**) and positive values represent embankment/spoil (**Fill**).
   - **Multi-DEM Composite Statistics:** Compute cell-by-cell **Minimum**, **Maximum**, **Mean**, or **Range (`Max − Min`)** across any number of overlapping DEMs.
3. **Set Output Grid Extent & Resolution:** Choose intersection or union extent, pixel spacing, and optional **Crop to Selected Polygon** boundary.
4. **Run Comparison:** Adds the styled difference raster to the map and outputs exact volumetric earthwork totals (m³, ft³, yd³ / BCY) plus area breakdown.

---

### Background Mathematical Calculations (DEM Compare)

#### 1. Pixel-Center Aligned Bilinear Resampling
When input DEMs have different resolutions or sub-pixel offsets, each output cell center $(x, y)$ is mapped into source grid coordinates $(f_c, f_r)$ aligned to pixel centers:

$$f_c = \frac{x - x_{\min}}{x_{\max} - x_{\min}} \cdot N_{\text{cols}} - 0.5, \qquad f_r = \frac{y_{\max} - y}{y_{\max} - y_{\min}} \cdot N_{\text{rows}} - 0.5$$

Let $c_0 = \lfloor f_c \rfloor$, $r_0 = \lfloor f_r \rfloor$, $d_x = f_c - c_0$, and $d_y = f_r - r_0$. The four surrounding cell weights are:

$$w_{00} = (1 - d_x)(1 - d_y), \quad w_{10} = d_x(1 - d_y), \quad w_{01} = (1 - d_x)d_y, \quad w_{11} = d_x d_y$$

To avoid eroding data edges when 1 to 3 neighboring cells are `NoData`, TopoPress GIS re-normalizes across valid neighbors provided their combined weight meets the validity threshold ($\sum w_{\text{valid}} \ge 0.25$):

$$Z(x, y) = \frac{\sum_{k \in \text{valid}} w_k Z_k}{\sum_{k \in \text{valid}} w_k} \qquad \left(\text{if } \sum w_{\text{valid}} \ge 0.25\right)$$

#### 2. Cell-by-Cell Elevation Difference & Earthwork Prism Volumes
For every valid overlapping pixel $(i, j)$ inside the optional crop polygon with ground cell area $A_{\text{cell}} = \Delta x \cdot \Delta y$ (in $\text{m}^2$):

$$\Delta Z_{i,j} = Z_{\text{after}}(i, j) - Z_{\text{before}}(i, j)$$

- **Cut Volume (Excavation, where $\Delta Z_{i,j} < 0$):**
  $$V_{\text{cut}} = \sum_{\Delta Z_{i,j} < 0} |\Delta Z_{i,j}| \cdot A_{\text{cell}}$$
- **Fill Volume (Embankment / Spoil, where $\Delta Z_{i,j} > 0$):**
  $$V_{\text{fill}} = \sum_{\Delta Z_{i,j} > 0} \Delta Z_{i,j} \cdot A_{\text{cell}}$$
- **Net Earthwork Balance:**
  $$V_{\text{net}} = V_{\text{fill}} - V_{\text{cut}}$$
- **Bank Cubic Yards (BCY) Conversion:**
  $$1\text{ m}^3 = 1.30795062\text{ yd}^3 \text{ (BCY)}, \qquad 1\text{ m}^3 = 35.3146667\text{ ft}^3$$

#### 3. Multi-DEM Summary Surfaces
For $K$ overlapping valid samples $\{Z_1, Z_2, \dots, Z_K\}$ at cell $(i,j)$:
- **Min:** $\min_k Z_k$
- **Max:** $\max_k Z_k$
- **Mean:** $\frac{1}{K} \sum_{k=1}^{K} Z_k$
- **Range:** $\max_k Z_k - \min_k Z_k$

#### 4. Polygon Crop Ray-Casting
When a crop polygon is supplied, each output cell center $(x, y)$ is tested against the polygon ring(s) using even-odd ray-casting across polygon edges (with hole rings inverted). Cells outside the polygon are assigned `NoData` and excluded from both rendered pixels and volume totals.

#### Worked Example — Cut/Fill Cell Summation
Suppose a 2 m × 2 m output grid ($A_{\text{cell}} = 4.0\text{ m}^2$) has 3 valid cells inside a pit boundary:
- Cell A: $Z_{\text{before}} = 412.0\text{ m}$, $Z_{\text{after}} = 408.5\text{ m} \implies \Delta Z = -3.5\text{ m}$ (Cut $= 3.5 \times 4.0 = 14.0\text{ m}^3$)
- Cell B: $Z_{\text{before}} = 410.0\text{ m}$, $Z_{\text{after}} = 407.0\text{ m} \implies \Delta Z = -3.0\text{ m}$ (Cut $= 3.0 \times 4.0 = 12.0\text{ m}^3$)
- Cell C: $Z_{\text{before}} = 405.0\text{ m}$, $Z_{\text{after}} = 407.5\text{ m} \implies \Delta Z = +2.5\text{ m}$ (Fill $= 2.5 \times 4.0 = 10.0\text{ m}^3$)
- **Totals:** $V_{\text{cut}} = 26.0\text{ m}^3$ ($34.01\text{ BCY}$), $V_{\text{fill}} = 10.0\text{ m}^3$ ($13.08\text{ BCY}$), $V_{\text{net}} = -16.0\text{ m}^3$ ($-20.93\text{ BCY}$ net excavation).

---

## 07. Mining Geology & Drillhole Modeling

Open **Toolbar → Mining** or **Mining → Mining Workbench** to access the Carlson-inspired **Geology, Stratigraphic Modeling, and Attribute Gridding** suite.

![Multi-Seam Sedimentary Stratigraphy & Drillhole Block Diagram](src/assets/images/manual_mining_stratigraphy_1798817966063.jpg)

### Drillhole Import & Stratigraphic Setup
- **Import Drillholes:** Load CSV drillhole records containing Hole ID, Easting/Northing (or Lon/Lat), Collar Elevation, Total Depth, and multi-seam Roof/Floor depths or thicknesses plus quality attributes (**Ash %**, **Sulfur %**, **BTU/lb**, **Moisture %**, **Specific Gravity**, **Volatile Matter %**, or custom numeric assays).
- **Sample Dataset:** Load a built-in realistic Appalachian multi-seam drillhole campaign with one click to test gridding, cross-sections, pinch-outs, and reserve calculations immediately.
- **Stratigraphic Cross-Sections:** Draw any section line across the map to plot projected drillholes, lithology intervals, roof/floor contacts, overburden thickness, and seam pinch-outs to scale.

### Generating Multi-Seam & Attribute Grids
For every seam in the stratigraphic column, TopoPress GIS can generate georeferenced raster grids directly onto the map:
- **Structural Grids:** Seam Roof Elevation, Seam Floor Elevation, Seam Thickness (Isopach), Overburden Depth, and Interburden Thickness between consecutive seams.
- **Quality Attribute Grids:** Ash (%), Sulfur (%), Calorific Value (BTU/lb), Moisture (%), Specific Gravity (SG), and any custom numeric drillhole attribute.

---

### Background Mathematical Calculations (Geology & Gridding)

TopoPress GIS provides four selectable spatial interpolators plus stratigraphic integrity controls:

#### 1. Inverse Distance Weighting (IDW)
At target grid node $\mathbf{x}_0$ using $N$ drillhole observations $z_i$ at Euclidean distances $d_i = \|\mathbf{x}_0 - \mathbf{x}_i\|$:

$$\hat{z}(\mathbf{x}_0) = \frac{\sum_{i=1}^{N} w_i z_i}{\sum_{i=1}^{N} w_i}, \qquad w_i = \frac{1}{(d_i + \varepsilon)^p}$$

where $p$ is the power exponent (default $p = 2$). If $d_i < 10^{-6}$, the exact drillhole value $z_i$ is returned.

#### 2. Delaunay Triangulation (TIN Barycentric Interpolation)
Drillhole collars are triangulated via Delaunay triangulation (`Delaunator`). For any point inside triangle $(A, B, C)$, barycentric weights $(\lambda_A, \lambda_B, \lambda_C)$ satisfy $\lambda_A + \lambda_B + \lambda_C = 1$ and $\mathbf{x}_0 = \lambda_A A + \lambda_B B + \lambda_C C$:

$$\hat{z}(\mathbf{x}_0) = \lambda_A z_A + \lambda_B z_B + \lambda_C z_C$$

TIN honors every drillhole exactly without overshoot and is ideal for dense drilling grids.

#### 3. Ordinary Kriging (Spherical Variogram Model)
Ordinary Kriging estimates the best linear unbiased prediction (BLUP) using an isotropic spherical variogram calibrated from sample variance ($\text{sill } C_0 + C_1$) and maximum drillhole pair spacing ($d_{\max}$):

- **Nugget Effect:** $C_0 = 0.04 \cdot \sigma^2$
- **Partial Sill:** $C_1 = 0.96 \cdot \sigma^2$
- **Effective Range:** $a = 0.65 \cdot d_{\max}$
- **Spherical Semivariogram:**

$$\gamma(h) = \begin{cases} 0, & h = 0 \\ C_0 + C_1 \left[\frac{3}{2}\left(\frac{h}{a}\right) - \frac{1}{2}\left(\frac{h}{a}\right)^3\right], & 0 < h \le a \\ C_0 + C_1, & h > a \end{cases}$$

Solving the $(N+1) \times (N+1)$ Lagrange system $\mathbf{\Gamma} \mathbf{w} = \mathbf{\gamma}_0$ yields optimal weights $\sum w_i = 1$ and estimate $\hat{z}(\mathbf{x}_0) = \sum_{i=1}^{N} w_i z_i$.

#### 4. Second-Order Regularized Polynomial Trend Surface
Fits a smooth regional structural dip surface via ridge-regularized least squares ($\lambda = 10^{-4}$):

$$\hat{z}(u, v) = \beta_0 + \beta_1 u + \beta_2 v + \beta_3 u^2 + \beta_4 uv + \beta_5 v^2$$

where $(u, v)$ are normalized coordinates relative to the project centroid.

#### 5. Pinch-Out Modeling & Non-Crossing Strata Enforcement
- **Zero-Thickness Pinch-Out Injection:** When a drillhole penetrates past a seam's expected horizon without intersecting the seam, a zero-thickness (`t = 0`) control point is injected so isopach contours naturally taper to zero instead of extrapolating false seam thickness across barren rock.
- **Stratigraphic Consistency (Non-Crossing Rule):** After gridding roof and floor grids across multiple seams ordered from top ($k=1$) to bottom ($k=M$):
  1. Seam roof is clamped below surface topography: $Z_{\text{roof}, k} \le Z_{\text{topo}}$.
  2. Seam floor is clamped at or below seam roof: $Z_{\text{floor}, k} \le Z_{\text{roof}, k}$ (negative thicknesses clamped to $0$).
  3. Lower seam roof cannot cross above an overlying seam's floor: $Z_{\text{roof}, k+1} \le Z_{\text{floor}, k}$.

---

## 08. Mining Reserves & Engineering Calculations

The **Mining Workbench** includes dedicated engineering calculators modeled on Carlson Mining modules for Surface Reserves, Highwall Pit Design, Underground Room-and-Pillar Stability, Production Timing, and Haulage Fleet Sizing.

![Open-Pit Surface Mine Cutaway with Benches, Catch Berms & Spoil Pile](src/assets/images/manual_surface_pit_benches_1798817965347.jpg)

![Underground Room-and-Pillar Mine Stability Cutaway](src/assets/images/manual_underground_pillars_1798817965698.jpg)

---

### Background Mathematical Calculations (Mining Engineering)

#### 1. Multi-Seam Reserve Tonnage & Quality Blending
For each valid cell $(i, j)$ inside the reserve polygon with cell area $A_{\text{cell}}$ and seam thickness $T_{i,j} > 0$:

- **In-Place Volume:** $V_{\text{seam}} = \sum A_{\text{cell}} \cdot T_{i,j}$
- **In-Place Tonnage:**
  $$W_{\text{in-place}} = V_{\text{seam}} \cdot \text{SG} \cdot \rho_w$$
  (metric tonnes where $\rho_w = 1.0\text{ t/m}^3$, or short tons using $1\text{ metric tonne} = 1.10231131\text{ short tons}$).
- **Run-of-Mine (ROM) Tonnage** with mining recovery $R$ and out-of-seam dilution $D$:
  $$W_{\text{ROM}} = W_{\text{in-place}} \cdot R \cdot (1 + D)$$
- **Clean / Saleable Tonnage** with preparation plant yield $Y$:
  $$W_{\text{clean}} = W_{\text{ROM}} \cdot Y$$
- **Thickness-Weighted Quality (per seam):**
  $$\bar{Q}_k = \frac{\sum_{i,j} Q_{k,i,j} \cdot T_{k,i,j}}{\sum_{i,j} T_{k,i,j}}$$
- **Tonnage-Weighted Multi-Seam Composite Blend:**
  $$\bar{Q}_{\text{blend}} = \frac{\sum_{k} \bar{Q}_k \cdot W_{\text{clean}, k}}{\sum_{k} W_{\text{clean}, k}}$$

#### 2. Sequential Overburden, Interburden & Strip Ratios
For stacked seams ordered top-down ($k = 1, 2, \dots, M$):
- **Primary Overburden (Top Seam $k=1$):** $H_{\text{OB}, 1} = \max(0, Z_{\text{topo}} - Z_{\text{roof}, 1})$
- **Interburden (Lower Seams $k > 1$):** $H_{\text{IB}, k} = \max(0, Z_{\text{floor}, k-1} - Z_{\text{roof}, k})$
- **Incremental Strip Ratio (BCY waste per clean ton):**
  $$\text{SR}_{\text{inc}, k} = \frac{V_{\text{waste}, k}\text{ (BCY)}}{W_{\text{clean}, k}\text{ (tons)}}$$
- **Cumulative Strip Ratio (down through seam $k$):**
  $$\text{SR}_{\text{cum}, k} = \frac{\sum_{m=1}^{k} V_{\text{waste}, m}\text{ (BCY)}}{\sum_{m=1}^{k} W_{\text{clean}, m}\text{ (tons)}}$$

#### 3. USGS Circular 891 Resource Classification
Each reserve cell's distance $d_{\min}$ to the nearest valid seam drillhole classifies tonnage into standard assurance categories:
- **Measured:** $d_{\min} \le 0.25\text{ mi}$ ($402.336\text{ m}$)
- **Indicated:** $0.25\text{ mi} < d_{\min} \le 0.75\text{ mi}$ ($1{,}207.008\text{ m}$)
- **Inferred:** $0.75\text{ mi} < d_{\min} \le 3.0\text{ mi}$ ($4{,}828.032\text{ m}$)

#### 4. Surface Pit Highwall Frustum & Spoil Swell
For a multi-bench pit with bench height $H_b$, face slope angle $\alpha$, catch berm width $B_w$, and $n$ benches (total depth $H = n \cdot H_b$):
- **Horizontal Setback per Bench:** $\Delta r = \frac{H_b}{\tan(\alpha)} + B_w$
- **Overall Highwall Slope Angle:** $\theta_{\text{overall}} = \arctan\!\left(\frac{H}{n \cdot \frac{H_b}{\tan\alpha} + (n - 1) B_w}\right)$
- **Frustum Volume between Pit Top Area $A_{\text{top}}$ and Pit Floor Area $A_{\text{bot}}$:**
  $$V_{\text{bank}} = \frac{H}{3} \left(A_{\text{top}} + A_{\text{bot}} + \sqrt{A_{\text{top}} \cdot A_{\text{bot}}}\right)$$
- **Loose Spoil Volume (with Swell Factor $S$, e.g., $S = 0.25$ for 25% swell):**
  $$V_{\text{loose}} = V_{\text{bank}} \cdot (1 + S)$$

#### 5. Underground Room-and-Pillar Stability (Mark-Bieniawski)
Given pillar width $W_p$ (ft), pillar length $L_p$ (ft), entry width $W_e$ (ft), mining height $H$ (ft), overburden cover depth $D$ (ft), and in-situ coal strength $S_1$ (default $900\text{ psi}$):

- **Mark-Bieniawski Rectangular Pillar Strength:**
  $$S_p = S_1 \left[0.64 + 0.54\left(\frac{W_p}{H}\right) - 0.18\left(\frac{W_p^2}{H \cdot L_p}\right)\right]$$
- **Areal Extraction Ratio:**
  $$e = 1 - \frac{W_p \cdot L_p}{(W_p + W_e)(L_p + W_e)}$$
- **Tributary Area Pillar Stress** (overburden gradient $\gamma_{\text{ob}} = 1.10\text{ psi/ft}$):
  $$\sigma_p = \frac{1.10 \cdot D}{1 - e}$$
- **Pillar Stability Factor (Safety Factor):**
  $$\text{SF} = \frac{S_p}{\sigma_p}$$
  *(Typical target $\text{SF} \ge 1.50$ for development panels and $\ge 2.00$ for main entries/barriers.)*

##### Worked Example — Mark-Bieniawski Stability Check
Suppose $W_p = 60\text{ ft}$, $L_p = 80\text{ ft}$, $W_e = 20\text{ ft}$, $H = 6\text{ ft}$, $D = 500\text{ ft}$, and $S_1 = 900\text{ psi}$:
1. **Strength:** $S_p = 900 \times \left[0.64 + 0.54(60/6) - 0.18\left(\frac{3600}{6 \times 80}\right)\right] = 900 \times [0.64 + 5.40 - 1.35] = 4{,}221\text{ psi}$
2. **Extraction Ratio:** $e = 1 - \frac{60 \times 80}{80 \times 100} = 1 - 0.60 = 0.40$ ($40.0\%$)
3. **Tributary Stress:** $\sigma_p = \frac{1.10 \times 500}{1 - 0.40} = \frac{550}{0.60} = 916.7\text{ psi}$
4. **Safety Factor:** $\text{SF} = \frac{4{,}221}{916.7} = \mathbf{4.60}$ (Stable)

#### 6. Pit Production Timing & Haulage Fleet Sizing
- **Production Schedule:** Divides total reserve tonnage and waste yardage across active pits/periods by daily equipment capacity, outputting mine life (months/years), period strip ratio, and cumulative cash/tonnage targets.
- **Haul Truck Cycle Time:**
  $$T_{\text{cycle}} = T_{\text{load}} + \frac{L_{\text{haul}}}{v_{\text{loaded}}} + T_{\text{dump}} + \frac{L_{\text{haul}}}{v_{\text{empty}}} + T_{\text{spot/queue}}$$
- **Truck Productivity & Fleet Count:**
  $$P_{\text{truck}} = \text{Payload} \cdot \frac{60}{T_{\text{cycle}}} \cdot \eta_{\text{avail}}, \qquad N_{\text{trucks}} = \left\lceil \frac{Q_{\text{target}}}{P_{\text{truck}}} \right\rceil$$

---

## 09. Exporting, Print Composer & Web Viewer

### Export Formats (`Toolbar → Export` or `File → Export`)
- **Vector Exports:** GeoJSON, Shapefile (`.zip`), KML, DXF, CSV (with coordinates and attributes).
- **Raster Exports:** GeoTIFF, Esri ASCII Grid (`.asc`), Georeferenced PNG/JPEG with world files.
- **MBTiles 1.3 Offline Package (`.mbtiles`):** Export any visible map extent and zoom range as a SQLite MBTiles 1.3 tile archive with **no artificial 600-tile cap** (bounded only by the MBTiles specification and available device memory, with live progress and cancellation).
- **Project Archive:** Save and reload complete `.topopress.json` workspace sessions.

### Print Composer (`Toolbar → Print`)
- Compose print-ready cartographic layouts (Letter, Tabloid, ANSI D/E, A4–A0) with dynamic title blocks, north arrows, dual metric/imperial scale bars, auto-generated legends, coordinate graticules, and high-DPI PNG/PDF output.

### Standalone Web Viewer (`Toolbar → Web Viewer`)
- Package selected map layers into a single self-contained HTML web map viewer for sharing with clients, surveyors, or stakeholders without requiring TopoPress GIS.

---

## 10. Keyboard Shortcuts & Revision Log

### Keyboard Shortcuts
| Shortcut | Action |
|---|---|
| `F1` | Open / Focus User Manual & Reference Guide |
| `V` / `Esc` | Pan / Cancel active drawing or close open dialog |
| `Shift + Drag` (Rectangle Tool) | Constrain rectangle to a perfect square |
| `Enter` / Double-Click | Finish drawing LineString or Polygon |
| `Backspace` (While Drawing) | Undo last placed sketch vertex |
| `Delete` / `Backspace` (Feature Selected) | Delete selected vector feature |
| `Ctrl + Z` / `Cmd + Z` | Undo last edit |
| `Ctrl + Y` / `Ctrl + Shift + Z` | Redo edit |
| `+` / `-` / Mouse Wheel | Zoom In / Zoom Out |

### Manual Revision Log
- **v1.5 (Current):** Added comprehensive interactive Help Manual (`F1`) with background calculation breakdowns, SVG schematics, generated engineering diagrams, and Markdown export. Documented USGS 3DEP 1m self-healing tile quality inspection, uncapped MBTiles 1.3 export, Exact Polygon Offset Buffer dialog, Rectangle/Square (`Shift`) drawing, Add/Delete Vertex & Delete Feature tools, In-Map Raster Cropping, Multi-Layer Create Elevation Grid, DEM Compare math, and the full Carlson-style Mining Geology & Engineering module.
