import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  BBox,
  Bookmark,
  GISLayer,
  LonLat,
  ProfilePoint,
  ProfileSample,
  TerrainShaderMode,
} from '../gis/types';
import {
  computeGridDerivatives,
  sampleElevationGrid,
  sampleGridElevationM,
  type ElevationGrid,
} from '../gis/elevation';
import {
  extractFeatureElevationM,
  getOverlayCapableLayers,
  layerHasElevationData,
  renderTerrainOverlayCanvas,
  resolveFeatureStrokeColor,
  type TerrainOverlaySelection,
  type VectorElevationMode,
} from '../gis/terrainTexture';
import { export3DSceneToSLPK } from '../gis/slpkExporter';
import { triggerBrowserDownload } from '../gis/formats';

interface TerrainViewport3DProps {
  projectName?: string;
  layers: GISLayer[];
  center: LonLat;
  zoom: number;
  isDarkTheme: boolean;
  offlineMode: boolean;
  verticalExaggeration: number;
  onVerticalExaggerationChange: (v: number) => void;
  bookmarks: Bookmark[];
  activeBookmark: Bookmark | null;
  profileLine: [LonLat, LonLat] | null;
  profilePoints?: ProfilePoint[];
  hoveredProfilePoint?: ProfileSample | null;
  onSelectBookmark: (bm: Bookmark) => void;
  onNotify?: (msg: string) => void;
}

const isSoftwareGl = (() => {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
})();

const DEM_RES_TIERS = [
  { label: 'Low', size: 48, interp: 'bilinear' as const, hint: '48×48 · Fast for large regional extents' },
  { label: 'Med', size: 96, interp: 'bilinear' as const, hint: '96×96 · Regional overview' },
  { label: 'Std', size: 160, interp: 'nearest' as const, hint: '160×160 · Balanced unsmoothed DEM' },
  { label: 'High', size: 256, interp: 'nearest' as const, hint: '256×256 · High detail 3DEP relief' },
  { label: 'Ultra', size: 384, interp: 'nearest' as const, hint: '384×384 · Sharp LiDAR terrain features' },
  { label: 'Full', size: 512, interp: 'nearest' as const, hint: '512×512 · Full native 1m DEM resolution' },
] as const;

function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m.dispose());
    } else if (mat) {
      mat.dispose();
    }
  });
}

export const TerrainViewport3D: React.FC<TerrainViewport3DProps> = ({
  projectName = 'TopoPress_3D_Scene',
  layers,
  center,
  zoom,
  isDarkTheme,
  offlineMode,
  verticalExaggeration,
  onVerticalExaggerationChange,
  bookmarks,
  activeBookmark,
  profileLine,
  profilePoints = [],
  hoveredProfilePoint = null,
  onSelectBookmark,
  onNotify,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const [hudOpen, setHudOpen] = useState(true);
  const [vectorDrawerOpen, setVectorDrawerOpen] = useState(false);
  const [slpkDrawerOpen, setSlpkDrawerOpen] = useState(false);
  const [slpkLayerName, setSlpkLayerName] = useState<string>(projectName);
  const [slpkUseVisualZ, setSlpkUseVisualZ] = useState(false);
  const [slpkIncludePlinth, setSlpkIncludePlinth] = useState(true);
  const [slpkExporting, setSlpkExporting] = useState(false);
  const [slpkStatus, setSlpkStatus] = useState<string | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [demGrid, setDemGrid] = useState<ElevationGrid | null>(null);
  const [demLoading, setDemLoading] = useState(false);
  const [demResTier, setDemResTier] = useState<number>(3); // Default: High (256x256 unsmoothed)

  // Raster / imagery overlay selection
  const overlayCapableLayers = useMemo(() => getOverlayCapableLayers(layers), [layers]);
  const vectorLayers = useMemo(() => layers.filter((l) => l.kind === 'vector'), [layers]);

  const [userOverlayChoice, setUserOverlayChoice] = useState<TerrainOverlaySelection | null>(null);
  const [overlayState, setOverlayState] = useState<{
    canvas: HTMLCanvasElement;
    bboxKey: string;
    label: string;
  } | null>(null);
  const [overlayLabel, setOverlayLabel] = useState<string>('Google Imagery');
  const [overlayLoading, setOverlayLoading] = useState(false);

  // Per-vector-layer 3D visibility & elevation mode ('drape' | 'elevation')
  const [showVectors3D, setShowVectors3D] = useState(true);
  const [vectorVisOverride, setVectorVisOverride] = useState<Record<string, boolean>>({});
  const [vectorElevModes, setVectorElevModes] = useState<Record<string, VectorElevationMode>>({});

  // Resolve effective overlay selection:
  // - Honor explicit user choice if built-in or still present in loaded layers
  // - Otherwise default to topmost visible loaded raster/tile layer
  // - If no raster/tile layers are loaded, default to Google Imagery
  const effectiveOverlay: TerrainOverlaySelection = useMemo(() => {
    if (userOverlayChoice) {
      if (
        userOverlayChoice === 'google-imagery' ||
        userOverlayChoice === 'google-hybrid' ||
        userOverlayChoice === 'dem-shader' ||
        overlayCapableLayers.some((l) => l.id === userOverlayChoice)
      ) {
        return userOverlayChoice;
      }
    }
    const topVisible = overlayCapableLayers.find((l) => l.visible);
    if (topVisible) return topVisible.id;
    return 'google-imagery';
  }, [userOverlayChoice, overlayCapableLayers]);

  const vectorElevationMeta = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const l of vectorLayers) {
      map[l.id] = layerHasElevationData(l);
    }
    return map;
  }, [vectorLayers]);

  const isVectorVisibleIn3D = (layer: GISLayer): boolean => {
    if (!showVectors3D) return false;
    if (layer.id in vectorVisOverride) return vectorVisOverride[layer.id];
    return layer.visible;
  };

  const getVectorMode = (layerId: string): VectorElevationMode =>
    vectorElevModes[layerId] ?? 'drape';

  const setAllVectorModes = (mode: VectorElevationMode) => {
    const next: Record<string, VectorElevationMode> = {};
    for (const l of vectorLayers) {
      next[l.id] = mode;
    }
    setVectorElevModes(next);
  };

  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const terrainGroupRef = useRef<THREE.Group | null>(null);
  const vectorGroupRef = useRef<THREE.Group | null>(null);
  const terrainTexRef = useRef<THREE.CanvasTexture | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const flyGoalRef = useRef<{ pos: THREE.Vector3; look: THREE.Vector3 } | null>(null);

  // Extract active raster shader mode for fallback vertex coloring
  const rasterLayer = layers.find((l) => l.kind === 'raster');
  const shaderMode: TerrainShaderMode = rasterLayer?.rasterShader?.mode ?? 'hypsometric';

  // Initialize Three.js WebGLRenderer once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('WebGL2 context unavailable on this device.');
      return;
    }
    rendererRef.current = renderer;

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth || 640, container.clientHeight || 480);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const bgHex = isDarkTheme ? 0x0c1118 : 0xdce6f2;
    scene.background = new THREE.Color(bgHex);
    scene.fog = new THREE.FogExp2(bgHex, 0.011);
    sceneRef.current = scene;

    // Mandatory studio environment reflection map
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(
      46,
      (container.clientWidth || 640) / Math.max(1, container.clientHeight || 480),
      0.1,
      400
    );
    camera.position.set(16, 13.5, 19);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.enableZoom = true;
    controls.enablePan = true;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.DOLLY,
    };
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minDistance = 4;
    controls.maxDistance = 65;
    controls.target.set(0, 1.4, 0);
    controlsRef.current = controls;

    // Prevent browser autoscroll circle when middle-clicking to pan
    const preventMiddleAutoScroll = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };
    renderer.domElement.addEventListener('mousedown', preventMiddleAutoScroll);

    // 3-point warm/cool outdoor studio rig
    const hemi = new THREE.HemisphereLight(0xcbe2ff, 0x3b352c, 0.78);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1dc, 1.45);
    sun.position.set(-18, 24, 14);
    sun.castShadow = !isSoftwareGl;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);

    const rim = new THREE.DirectionalLight(0x7dd3fc, 0.42);
    rim.position.set(18, 10, -18);
    scene.add(rim);

    // Subtle ground reference grid skirt
    const grid = new THREE.GridHelper(34, 17, 0x334155, 0x1e293b);
    grid.position.y = -0.04;
    scene.add(grid);

    const terrainGroup = new THREE.Group();
    const vectorGroup = new THREE.Group();
    terrainGroup.add(vectorGroup);
    scene.add(terrainGroup);
    terrainGroupRef.current = terrainGroup;
    vectorGroupRef.current = vectorGroup;

    // On-demand render scheduler (software WebGL safe)
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function requestRender() {
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        renderDirty = false;
        const now = performance.now();
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;

        let keepAnimating = false;
        if (flyGoalRef.current) {
          const { pos, look } = flyGoalRef.current;
          camera.position.x = THREE.MathUtils.damp(camera.position.x, pos.x, 6, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, pos.y, 6, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, pos.z, 6, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, look.x, 6, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, look.y, 6, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, look.z, 6, dt);
          if (camera.position.distanceTo(pos) < 0.08 && controls.target.distanceTo(look) < 0.08) {
            flyGoalRef.current = null;
          } else {
            keepAnimating = true;
          }
        }

        controls.update();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty || keepAnimating) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    requestRenderRef.current = requestRender;

    controls.addEventListener('start', () => {
      flyGoalRef.current = null;
    });
    controls.addEventListener('change', requestRender);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('WebGL context lost — click Reset View or switch to 2D Map.');
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    const ro = new ResizeObserver(() => {
      const w = container.clientWidth || 640;
      const h = Math.max(1, container.clientHeight || 480);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    ro.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    requestRender();

    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      controls.dispose();
      terrainTexRef.current?.dispose();
      terrainTexRef.current = null;
      renderer.domElement.removeEventListener('mousedown', preventMiddleAutoScroll);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  // Update theme sky/fog color
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const bgHex = isDarkTheme ? 0x0c1118 : 0xdce6f2;
    scene.background = new THREE.Color(bgHex);
    scene.fog = new THREE.FogExp2(bgHex, 0.011);
    requestRenderRef.current();
  }, [isDarkTheme]);

  // Fly to bookmark smoothly
  useEffect(() => {
    if (!activeBookmark) return;
    const rad = (activeBookmark.heading3D * Math.PI) / 180;
    const dist = 19;
    const height = 10 + (activeBookmark.pitch3D / 90) * 10;
    flyGoalRef.current = {
      pos: new THREE.Vector3(Math.cos(rad) * dist, height, Math.sin(rad) * dist),
      look: new THREE.Vector3(0, 1.6, 0),
    };
    requestRenderRef.current();
  }, [activeBookmark]);

  // Fetch live USGS 3DEP 1m/bare-earth DEM grid whenever viewport extent or DEM resolution changes
  useEffect(() => {
    const spanDeg = Math.max(0.004, Math.min(45, 0.08 * Math.pow(2, 13.4 - zoom)));
    const latHalf = spanDeg * 0.5;
    const cosLat = Math.max(0.15, Math.cos((center[1] * Math.PI) / 180));
    const lonHalf = latHalf / cosLat;
    const bbox: BBox = {
      minLon: Math.max(-179.9, center[0] - lonHalf),
      maxLon: Math.min(179.9, center[0] + lonHalf),
      minLat: Math.max(-84.5, center[1] - latHalf),
      maxLat: Math.min(84.5, center[1] + latHalf),
    };

    const tier = DEM_RES_TIERS[Math.max(0, Math.min(DEM_RES_TIERS.length - 1, demResTier))];
    const midLat = (bbox.minLat + bbox.maxLat) / 2;
    const widthM = Math.max(64, (bbox.maxLon - bbox.minLon) * 111320 * Math.cos((midLat * Math.PI) / 180));
    const heightM = Math.max(64, (bbox.maxLat - bbox.minLat) * 110975);
    // Avoid oversampling beyond native 1m USGS 3DEP pixels when zoomed into very small sites
    const cols = Math.max(48, Math.min(tier.size, Math.ceil(widthM)));
    const rows = Math.max(48, Math.min(tier.size, Math.ceil(heightM)));

    const controller = new AbortController();
    setDemLoading(true);
    const timer = window.setTimeout(() => {
      sampleElevationGrid(bbox, cols, rows, !offlineMode, controller.signal, tier.interp)
        .then((grid) => {
          if (!controller.signal.aborted) {
            setDemGrid(grid);
            setDemLoading(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setDemLoading(false);
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [center[0], center[1], zoom, offlineMode, demResTier]);

  const demBBoxKey = demGrid
    ? `${demGrid.bbox.minLon.toFixed(6)},${demGrid.bbox.minLat.toFixed(6)},${demGrid.bbox.maxLon.toFixed(6)},${demGrid.bbox.maxLat.toFixed(6)}`
    : '';
  const isLocalRasterOverlay = useMemo(
    () => layers.some((l) => l.id === effectiveOverlay && l.kind === 'raster'),
    [layers, effectiveOverlay]
  );

  // Composite selected raster / Google Imagery overlay texture onto 3D Terrain
  useEffect(() => {
    if (!demGrid) return;
    if (effectiveOverlay === 'dem-shader') {
      setOverlayState(null);
      setOverlayLabel('3DEP Elevation Shader');
      setOverlayLoading(false);
      return;
    }

    const targetBBoxKey = demBBoxKey;
    const controller = new AbortController();
    setOverlayLoading(true);

    renderTerrainOverlayCanvas(demGrid, effectiveOverlay, layers, offlineMode, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res) {
          setOverlayState({ canvas: res.canvas, bboxKey: targetBBoxKey, label: res.label });
          setOverlayLabel(res.label);
        } else {
          setOverlayState(null);
          setOverlayLabel(offlineMode ? 'Offline DEM Shader' : '3DEP Elevation Shader');
        }
        setOverlayLoading(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setOverlayState(null);
          setOverlayLoading(false);
        }
      });

    return () => controller.abort();
  }, [demBBoxKey, isLocalRasterOverlay ? demGrid : null, effectiveOverlay, layers, offlineMode]);

  const matchedOverlayCanvas =
    overlayState && overlayState.bboxKey === demBBoxKey ? overlayState.canvas : null;

  // Rebuild 3D Terrain Mesh + Draped/Elevated Vector Overlays + Terrain Profile Line
  useEffect(() => {
    const group = terrainGroupRef.current;
    const renderer = rendererRef.current;
    if (!group || !demGrid) return;

    // Dispose prior terrain mesh/plinth/vector children cleanly
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      disposeObject3D(child);
    }

    // Dispose prior terrain texture
    if (terrainTexRef.current) {
      terrainTexRef.current.dispose();
      terrainTexRef.current = null;
    }

    const { bbox, cols, rows, minM, maxM } = demGrid;
    const { minLon, maxLon, minLat, maxLat } = bbox;

    const midLat = (minLat + maxLat) / 2;
    const widthM = Math.max(100, (maxLon - minLon) * 111320 * Math.cos((midLat * Math.PI) / 180));
    const heightM = Math.max(100, (maxLat - minLat) * 110975);
    const maxSpanM = Math.max(widthM, heightM);
    const worldSize = 22;
    const worldW = worldSize * (widthM / maxSpanM);
    const worldH = worldSize * (heightM / maxSpanM);

    const segsX = cols - 1;
    const segsZ = rows - 1;
    const geo = new THREE.PlaneGeometry(worldW, worldH, segsX, segsZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const reliefM = Math.max(10, maxM - minM);
    const trueMetricScale = worldW / widthM;
    const elevScale =
      Math.min(5.2 / reliefM, Math.max(trueMetricScale, 0.55 / Math.max(120, reliefM))) *
      verticalExaggeration;
    const baseElevM = minM;

    const useTextureOverlay = Boolean(matchedOverlayCanvas);

    if (useTextureOverlay) {
      // Fast direct raw elevation displacement for crisp unsmoothed high-res (up to 512x512) meshes
      const vals = demGrid.values;
      for (let i = 0; i < pos.count; i++) {
        pos.setY(i, Math.max(0.05, (vals[i] - baseElevM) * elevScale));
      }
    } else {
      const colors = new Float32Array(pos.count * 3);
      const tmpColor = new THREE.Color();

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const d = computeGridDerivatives(demGrid, c, r, 315, 44, 1.5);
          const wy = Math.max(0.05, (d.elevationM - baseElevM) * elevScale);
          pos.setY(i, wy);

          if (shaderMode === 'slope') {
            const s = Math.min(1, d.slopeDeg / 38);
            tmpColor.setHSL(0.36 * (1 - s), 0.72, 0.44);
          } else if (shaderMode === 'aspect') {
            tmpColor.setHSL(d.aspectDeg / 360, 0.58, 0.48);
          } else if (shaderMode === 'hillshade') {
            const g = 0.25 + (d.hillshade / 255) * 0.65;
            tmpColor.setRGB(g * 0.94, g * 0.97, g);
          } else {
            const t = Math.max(0, Math.min(1, (d.elevationM - minM) / reliefM));
            if (t < 0.35) tmpColor.setRGB(0.22 + t * 0.5, 0.46 + t * 0.35, 0.3 + t * 0.1);
            else if (t < 0.7)
              tmpColor.setRGB(0.45 + (t - 0.35) * 0.6, 0.56 - (t - 0.35) * 0.18, 0.34);
            else
              tmpColor.setRGB(
                0.68 + (t - 0.7) * 0.5,
                0.58 + (t - 0.7) * 0.55,
                0.48 + (t - 0.7) * 0.65
              );
          }
          colors[i * 3] = tmpColor.r;
          colors[i * 3 + 1] = tmpColor.g;
          colors[i * 3 + 2] = tmpColor.b;
        }
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    geo.computeVertexNormals();

    let terrainMat: THREE.MeshStandardMaterial;
    if (useTextureOverlay && matchedOverlayCanvas) {
      const tex = new THREE.CanvasTexture(matchedOverlayCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 4;
      tex.needsUpdate = true;
      terrainTexRef.current = tex;

      terrainMat = new THREE.MeshStandardMaterial({
        map: tex,
        color: 0xffffff,
        roughness: 0.9,
        metalness: 0.02,
        flatShading: false,
      });
    } else {
      terrainMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.04,
        flatShading: false,
      });
    }

    const terrainMesh = new THREE.Mesh(geo, terrainMat);
    terrainMesh.receiveShadow = !isSoftwareGl;
    terrainMesh.castShadow = !isSoftwareGl;
    group.add(terrainMesh);

    // Solid geological plinth base skirt beneath the terrain block
    const skirtMat = new THREE.MeshStandardMaterial({
      color: isDarkTheme ? 0x1e293b : 0x64748b,
      roughness: 0.92,
      metalness: 0.05,
    });
    const basePlinth = new THREE.Mesh(new THREE.BoxGeometry(worldW, 0.4, worldH), skirtMat);
    basePlinth.position.y = -0.22;
    group.add(basePlinth);

    const lonSpan = Math.max(1e-9, maxLon - minLon);
    const latSpan = Math.max(1e-9, maxLat - minLat);
    const cellLon = lonSpan / Math.max(1, cols - 1);
    const cellLat = latSpan / Math.max(1, rows - 1);

    const elevMToWorldY = (elevM: number, yOffset = 0): number =>
      Math.max(0.05, (elevM - baseElevM) * elevScale) + yOffset;

    const lonLatToWorld = (
      lon: number,
      lat: number,
      overrideElevM: number | null = null,
      yOffset = 0
    ): THREE.Vector3 => {
      const cLon = Math.max(minLon, Math.min(maxLon, lon));
      const cLat = Math.max(minLat, Math.min(maxLat, lat));
      const tx = (cLon - minLon) / lonSpan;
      const tz = 1 - (cLat - minLat) / latSpan;
      const wx = (tx - 0.5) * worldW;
      const wz = (tz - 0.5) * worldH;
      const elev = overrideElevM !== null ? overrideElevM : sampleGridElevationM(demGrid, cLon, cLat);
      return new THREE.Vector3(wx, elevMToWorldY(elev, yOffset), wz);
    };

    const inExpandedBBox = (lon: number, lat: number): boolean =>
      lon >= minLon - lonSpan * 0.25 &&
      lon <= maxLon + lonSpan * 0.25 &&
      lat >= minLat - latSpan * 0.25 &&
      lat <= maxLat + latSpan * 0.25;

    const coordsOverlapBBox = (coords: LonLat[]): boolean => {
      let cMinLon = Infinity;
      let cMaxLon = -Infinity;
      let cMinLat = Infinity;
      let cMaxLat = -Infinity;
      for (const pt of coords) {
        if (pt[0] < cMinLon) cMinLon = pt[0];
        if (pt[0] > cMaxLon) cMaxLon = pt[0];
        if (pt[1] < cMinLat) cMinLat = pt[1];
        if (pt[1] > cMaxLat) cMaxLat = pt[1];
      }
      return !(cMaxLon < minLon || cMinLon > maxLon || cMaxLat < minLat || cMinLat > maxLat);
    };

    // Densify draped polylines along the DEM grid so lines hug ridges & valleys cleanly
    const build3DPolylinePoints = (
      coords: LonLat[],
      mode: VectorElevationMode,
      feature: NonNullable<GISLayer['features']>[number],
      yOffset: number
    ): THREE.Vector3[] => {
      const out: THREE.Vector3[] = [];
      for (let idx = 0; idx < coords.length; idx++) {
        const curr = coords[idx];
        const next = coords[idx + 1];

        const zCurr = mode === 'elevation' ? extractFeatureElevationM(feature, curr) : null;
        if (inExpandedBBox(curr[0], curr[1])) {
          out.push(lonLatToWorld(curr[0], curr[1], zCurr, yOffset));
        }

        if (next && mode === 'drape' && (inExpandedBBox(curr[0], curr[1]) || inExpandedBBox(next[0], next[1]))) {
          const stepsLon = Math.abs(next[0] - curr[0]) / Math.max(1e-6, cellLon * 1.4);
          const stepsLat = Math.abs(next[1] - curr[1]) / Math.max(1e-6, cellLat * 1.4);
          const subSteps = Math.min(20, Math.floor(Math.max(stepsLon, stepsLat)));
          for (let s = 1; s < subSteps; s++) {
            const t = s / subSteps;
            const iLon = curr[0] + (next[0] - curr[0]) * t;
            const iLat = curr[1] + (next[1] - curr[1]) * t;
            if (inExpandedBBox(iLon, iLat)) {
              out.push(lonLatToWorld(iLon, iLat, null, yOffset));
            }
          }
        }
      }
      return out;
    };

    // Render visible vector layers (either Draped onto Terrain or at Layer Elevation)
    const vecGroup = new THREE.Group();
    vectorGroupRef.current = vecGroup;

    if (showVectors3D) {
      for (const layer of vectorLayers) {
        if (!isVectorVisibleIn3D(layer) || !layer.features || layer.features.length === 0) continue;
        const elevMode = getVectorMode(layer.id);

        for (const f of layer.features) {
          const strokeHex = resolveFeatureStrokeColor(layer, f);
          const strokeColor = new THREE.Color(strokeHex);

          if (f.geometry.type === 'LineString') {
            const coords = f.geometry.coordinates as LonLat[];
            if (!coordsOverlapBBox(coords)) continue;
            const pts = build3DPolylinePoints(coords, elevMode, f, elevMode === 'drape' ? 0.08 : 0.03);
            if (pts.length >= 2) {
              const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
              const lineMat = new THREE.LineBasicMaterial({
                color: strokeColor,
                transparent: layer.opacity < 0.99,
                opacity: layer.opacity,
              });
              vecGroup.add(new THREE.Line(lineGeo, lineMat));
            }
          } else if (f.geometry.type === 'Polygon') {
            const ring = (f.geometry.coordinates as LonLat[][])[0] ?? [];
            if (ring.length < 3 || !coordsOverlapBBox(ring)) continue;
            const pts = build3DPolylinePoints(ring, elevMode, f, elevMode === 'drape' ? 0.1 : 0.04);
            if (pts.length >= 3) {
              const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
              const lineMat = new THREE.LineBasicMaterial({
                color: strokeColor,
                transparent: layer.opacity < 0.99,
                opacity: layer.opacity,
              });
              vecGroup.add(new THREE.Line(lineGeo, lineMat));

              // For elevated polygons, draw subtle drop-lines from vertices to terrain if hovering above ground
              if (elevMode === 'elevation') {
                const dropPts: THREE.Vector3[] = [];
                const stride = Math.max(1, Math.floor(ring.length / 16));
                for (let k = 0; k < ring.length; k += stride) {
                  const pt = ring[k];
                  if (pt[0] < minLon || pt[0] > maxLon || pt[1] < minLat || pt[1] > maxLat) continue;
                  const zM = extractFeatureElevationM(f, pt);
                  if (zM === null) continue;
                  const topP = lonLatToWorld(pt[0], pt[1], zM, 0.04);
                  const groundP = lonLatToWorld(pt[0], pt[1], null, 0.02);
                  if (Math.abs(topP.y - groundP.y) > 0.12) {
                    dropPts.push(groundP, topP);
                  }
                }
                if (dropPts.length >= 2) {
                  const dropGeo = new THREE.BufferGeometry().setFromPoints(dropPts);
                  const dropMat = new THREE.LineBasicMaterial({
                    color: strokeColor,
                    transparent: true,
                    opacity: 0.4,
                  });
                  vecGroup.add(new THREE.LineSegments(dropGeo, dropMat));
                }
              }
            }
          } else if (f.geometry.type === 'Point') {
            const coord = f.geometry.coordinates as LonLat;
            const [lon, lat] = coord;
            if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
            const zM = elevMode === 'elevation' ? extractFeatureElevationM(f, coord) : null;
            const p = lonLatToWorld(lon, lat, zM, 0);
            const groundP = lonLatToWorld(lon, lat, null, 0);

            const beacon = new THREE.Group();
            const base = new THREE.Mesh(
              new THREE.CylinderGeometry(0.16, 0.2, 0.07, 12),
              new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7, metalness: 0.3 })
            );
            const mast = new THREE.Mesh(
              new THREE.CylinderGeometry(0.035, 0.035, 0.5, 10),
              new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.65 })
            );
            mast.position.y = 0.26;
            const head = new THREE.Mesh(
              new THREE.OctahedronGeometry(0.15, 0),
              new THREE.MeshStandardMaterial({ color: strokeColor, roughness: 0.25, metalness: 0.45 })
            );
            head.position.y = 0.58;
            beacon.add(base, mast, head);
            beacon.position.copy(p);
            vecGroup.add(beacon);

            // Plumb drop-line down to terrain surface when point sits above ground at its own elevation
            if (elevMode === 'elevation' && Math.abs(p.y - groundP.y) > 0.12) {
              const stemGeo = new THREE.BufferGeometry().setFromPoints([groundP, p]);
              const stemMat = new THREE.LineBasicMaterial({
                color: strokeColor,
                transparent: true,
                opacity: 0.65,
              });
              vecGroup.add(new THREE.Line(stemGeo, stemMat));
            }
          }
        }
      }
    }
    group.add(vecGroup);

    // Draw terrain-draped profile line, placed profile points, and live hover beacon if active
    if (profileLine) {
      const profSteps = 48;
      const profPts: THREE.Vector3[] = [];
      for (let s = 0; s <= profSteps; s++) {
        const t = s / profSteps;
        const lon = profileLine[0][0] + (profileLine[1][0] - profileLine[0][0]) * t;
        const lat = profileLine[0][1] + (profileLine[1][1] - profileLine[0][1]) * t;
        if (inExpandedBBox(lon, lat)) {
          profPts.push(lonLatToWorld(lon, lat, null, 0.08));
        }
      }
      if (profPts.length >= 2) {
        const profGeo = new THREE.BufferGeometry().setFromPoints(profPts);
        const profMat = new THREE.LineBasicMaterial({ color: 0xf97316 });
        group.add(new THREE.Line(profGeo, profMat));
      }

      for (const pt of profilePoints) {
        if (!inExpandedBBox(pt.lon, pt.lat)) continue;
        const wp = lonLatToWorld(pt.lon, pt.lat, null, 0.08);
        const pin = new THREE.Group();
        const mast = new THREE.Mesh(
          new THREE.CylinderGeometry(0.03, 0.03, 0.7, 6),
          new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.35 })
        );
        mast.position.y = 0.35;
        const orb = new THREE.Mesh(
          new THREE.SphereGeometry(0.14, 12, 12),
          new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.2, metalness: 0.25 })
        );
        orb.position.y = 0.75;
        pin.add(mast, orb);
        pin.position.copy(wp);
        group.add(pin);
      }

      if (hoveredProfilePoint && inExpandedBBox(hoveredProfilePoint.lon, hoveredProfilePoint.lat)) {
        const hp = lonLatToWorld(hoveredProfilePoint.lon, hoveredProfilePoint.lat, null, 0.08);
        const hoverPin = new THREE.Group();
        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(0.035, 0.035, 1.05, 8),
          new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.25 })
        );
        stem.position.y = 0.525;
        const head = new THREE.Mesh(
          new THREE.SphereGeometry(0.18, 14, 14),
          new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            emissive: 0x0284c7,
            emissiveIntensity: 0.5,
            roughness: 0.2,
          })
        );
        head.position.y = 1.1;
        hoverPin.add(stem, head);
        hoverPin.position.copy(hp);
        group.add(hoverPin);
      }
    }

    requestRenderRef.current();
  }, [
    demGrid,
    matchedOverlayCanvas,
    layers,
    vectorLayers,
    showVectors3D,
    vectorVisOverride,
    vectorElevModes,
    verticalExaggeration,
    shaderMode,
    isDarkTheme,
    profileLine,
    profilePoints,
    hoveredProfilePoint,
  ]);

  if (webglError) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-900 text-slate-300 p-6 text-center">
        <p className="text-sm font-medium">{webglError}</p>
        <p className="text-xs text-slate-400 mt-1">
          Switch to 2D Map mode in the toolbar to continue editing.
        </p>
      </div>
    );
  }

  const visibleVectorLayers = vectorLayers.filter((l) => isVectorVisibleIn3D(l));
  const activeVectorCount = visibleVectorLayers.length;
  const activeResTier = DEM_RES_TIERS[Math.max(0, Math.min(DEM_RES_TIERS.length - 1, demResTier))];
  const demGsdLabel = (() => {
    if (!demGrid) return '';
    const midLat = (demGrid.bbox.minLat + demGrid.bbox.maxLat) / 2;
    const widthM =
      (demGrid.bbox.maxLon - demGrid.bbox.minLon) * 111320 * Math.cos((midLat * Math.PI) / 180);
    const gsdM = widthM / Math.max(1, demGrid.cols - 1);
    return gsdM >= 100
      ? `${(gsdM / 1000).toFixed(2)}km/px`
      : gsdM >= 10
        ? `${gsdM.toFixed(0)}m/px`
        : `${gsdM.toFixed(1)}m/px`;
  })();

  const handleExportSlpk = async () => {
    if (!demGrid || slpkExporting) return;
    setSlpkExporting(true);
    setSlpkStatus('Preparing 3D terrain scene...');
    try {
      const result = await export3DSceneToSLPK({
        layerName: slpkLayerName.trim() || projectName || 'TopoPress_3D_Terrain',
        demGrid,
        overlayCanvas: matchedOverlayCanvas,
        shaderMode,
        isDarkTheme,
        verticalExaggeration: slpkUseVisualZ ? verticalExaggeration : 1.0,
        includePlinth: slpkIncludePlinth,
        includeVectors: showVectors3D && visibleVectorLayers.length > 0,
        vectorLayers: visibleVectorLayers,
        vectorElevModes,
        profileLine,
        profilePoints,
        onProgress: (stage) => setSlpkStatus(stage),
      });

      triggerBrowserDownload(result.blob, result.filename);
      const sizeMb = (result.sizeBytes / (1024 * 1024)).toFixed(2);
      const totalTris = (result.terrainTriangles + result.overlayTriangles).toLocaleString();
      const summary = `Exported ${result.filename} (${sizeMb} MB · ${totalTris} triangles${
        result.vectorFeatureCount > 0 ? ` · ${result.vectorFeatureCount} 3D features` : ''
      })`;
      setSlpkStatus(summary);
      onNotify?.(summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SLPK export failed';
      setSlpkStatus(`Error: ${msg}`);
      onNotify?.(`SLPK export failed: ${msg}`);
    } finally {
      setSlpkExporting(false);
    }
  };

  return (
    <div className="relative w-full h-full overflow-hidden select-none">
      {/* Dedicated WebGL canvas mount — isolated from React HUD siblings */}
      <div ref={mountRef} className="w-full h-full" />

      {/* Minimal top-left mode label (no backdrop-blur over WebGL) */}
      <div className="absolute top-3 left-3 z-10 px-2.5 py-1 rounded bg-slate-950/85 border border-slate-700 text-slate-100 text-xs font-mono tabular-nums">
        {demLoading
          ? `3D Terrain · Loading USGS 3DEP DEM (${activeResTier.label} ${activeResTier.size}×${activeResTier.size})...`
          : demGrid
            ? `3D Terrain · ${demGrid.source === 'USGS-3DEP-1m-Live' ? 'USGS 3DEP 1m DEM' : 'Offline Fallback'} (${demGrid.cols}×${demGrid.rows} · ${demGsdLabel}) · ${Math.round(demGrid.minM)}m–${Math.round(demGrid.maxM)}m · ${overlayLoading ? 'Loading Overlay...' : overlayLabel} · ${verticalExaggeration.toFixed(1)}×`
            : `3D Terrain · ${verticalExaggeration.toFixed(1)}× Exaggeration`}
      </div>

      {/* Collapsible Unified Bottom Control Dock */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[96%]">
        {/* Expandable Vector Layers Elevation / Drape Drawer (attached directly above bottom dock) */}
        {hudOpen && vectorDrawerOpen && (
          <div className="mb-1.5 w-[min(560px,92vw)] max-h-56 overflow-y-auto rounded bg-slate-950/95 border border-slate-700 text-slate-100 text-xs shadow-2xl p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 cursor-pointer font-semibold text-slate-200">
                  <input
                    type="checkbox"
                    checked={showVectors3D}
                    onChange={(e) => setShowVectors3D(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>3D Vector Layers ({vectorLayers.length})</span>
                </label>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setAllVectorModes('drape')}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-slate-200 whitespace-nowrap"
                >
                  Drape All
                </button>
                <button
                  type="button"
                  onClick={() => setAllVectorModes('elevation')}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-slate-200 whitespace-nowrap"
                >
                  Use Layer Elev All
                </button>
                <button
                  type="button"
                  onClick={() => setVectorDrawerOpen(false)}
                  className="px-1.5 py-0.5 rounded text-slate-400 hover:text-white text-[11px]"
                  title="Close Vector Controls"
                >
                  ✕
                </button>
              </div>
            </div>

            {vectorLayers.length === 0 ? (
              <div className="py-2 text-center text-[11px] text-slate-400">
                No vector layers loaded. Import GeoJSON/KML/GPX, digitize features, or generate 3DEP Contours to display them in 3D.
              </div>
            ) : (
              <div className="space-y-1">
                {vectorLayers.map((layer) => {
                  const visible3d = isVectorVisibleIn3D(layer);
                  const elevMode = getVectorMode(layer.id);
                  const hasZ = vectorElevationMeta[layer.id];
                  const swatch = layer.symbology?.strokeColor ?? '#10b981';

                  return (
                    <div
                      key={layer.id}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-900/90 border border-slate-800"
                    >
                      <label className="flex items-center gap-2 min-w-0 cursor-pointer flex-1">
                        <input
                          type="checkbox"
                          checked={visible3d}
                          disabled={!showVectors3D}
                          onChange={(e) =>
                            setVectorVisOverride((prev) => ({
                              ...prev,
                              [layer.id]: e.target.checked,
                            }))
                          }
                          className="accent-emerald-500 shrink-0"
                        />
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0 border border-white/20"
                          style={{ backgroundColor: swatch }}
                        />
                        <span className="truncate text-[11px] font-medium text-slate-100">
                          {layer.name}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400 shrink-0">
                          ({layer.features?.length ?? 0})
                        </span>
                        {hasZ && (
                          <span className="px-1 py-0.2 rounded bg-emerald-950 border border-emerald-700/60 text-emerald-300 text-[9.5px] font-mono shrink-0">
                            Z-Elev
                          </span>
                        )}
                      </label>

                      <select
                        value={elevMode}
                        disabled={!visible3d}
                        onChange={(e) =>
                          setVectorElevModes((prev) => ({
                            ...prev,
                            [layer.id]: e.target.value as VectorElevationMode,
                          }))
                        }
                        title={
                          hasZ
                            ? 'Choose whether to drape this vector layer over the USGS 3DEP terrain or place it at its own elevation'
                            : 'No elevation attribute detected — Use Layer Elevation will fall back to terrain'
                        }
                        className="px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-[10.5px] text-slate-100 disabled:opacity-40 shrink-0"
                      >
                        <option value="drape">Drape on Terrain</option>
                        <option value="elevation">
                          {hasZ ? 'Use Layer Elevation' : 'Use Layer Elevation (auto-drape)'}
                        </option>
                      </select>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Expandable Export 3D Scene to .SLPK Drawer */}
        {hudOpen && slpkDrawerOpen && (
          <div className="mb-1.5 w-[min(460px,92vw)] rounded bg-slate-950/95 border border-slate-700 text-slate-100 text-xs shadow-2xl p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
              <div className="font-semibold text-slate-100">
                Export 3D Scene to Esri I3S (.slpk)
              </div>
              <button
                type="button"
                onClick={() => setSlpkDrawerOpen(false)}
                className="px-1.5 py-0.5 rounded text-slate-400 hover:text-white text-[11px]"
                title="Close SLPK Export Panel"
              >
                ✕
              </button>
            </div>

            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Scene Layer Name</span>
                <input
                  type="text"
                  value={slpkLayerName}
                  onChange={(e) => setSlpkLayerName(e.target.value)}
                  placeholder="TopoPress_3D_Scene"
                  className="w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-emerald-500"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-1.5 cursor-pointer px-2 py-1.5 rounded bg-slate-900/80 border border-slate-800">
                  <input
                    type="radio"
                    name="slpk-zscale"
                    checked={!slpkUseVisualZ}
                    onChange={() => setSlpkUseVisualZ(false)}
                    className="accent-emerald-500"
                  />
                  <div>
                    <div className="text-[11px] font-medium text-slate-100">True 1.0× Elevation</div>
                    <div className="text-[10px] text-slate-400">Real-world WGS84 meters</div>
                  </div>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer px-2 py-1.5 rounded bg-slate-900/80 border border-slate-800">
                  <input
                    type="radio"
                    name="slpk-zscale"
                    checked={slpkUseVisualZ}
                    onChange={() => setSlpkUseVisualZ(true)}
                    className="accent-emerald-500"
                  />
                  <div>
                    <div className="text-[11px] font-medium text-slate-100">
                      Current {verticalExaggeration.toFixed(1)}× Z-Scale
                    </div>
                    <div className="text-[10px] text-slate-400">Matches 3D view relief</div>
                  </div>
                </label>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={slpkIncludePlinth}
                  onChange={(e) => setSlpkIncludePlinth(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Include 3D geological base plinth block</span>
              </label>

              <div className="rounded bg-slate-900/70 border border-slate-800 px-2.5 py-1.5 text-[10.5px] font-mono text-slate-300 space-y-0.5">
                <div>
                  Surface: {demGrid ? `${demGrid.cols}×${demGrid.rows} DEM (${((demGrid.cols - 1) * (demGrid.rows - 1) * 2).toLocaleString()} tris)` : 'Loading...'}
                </div>
                <div>
                  Texture: {matchedOverlayCanvas ? `${overlayLabel} (${matchedOverlayCanvas.width}×${matchedOverlayCanvas.height})` : `Baked 3DEP ${shaderMode} shader`}
                </div>
                <div>
                  Overlays: {showVectors3D ? `${activeVectorCount} vector layer${activeVectorCount === 1 ? '' : 's'}` : 'Vectors hidden'}
                  {profileLine ? ' + 3D Profile Line' : ''}
                  {profilePoints.length > 0 ? ` (${profilePoints.length} pins)` : ''}
                </div>
              </div>

              {slpkStatus && (
                <div className="text-[11px] text-emerald-300 font-mono truncate" title={slpkStatus}>
                  {slpkStatus}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setSlpkDrawerOpen(false)}
                  className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 text-[11px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!demGrid || demLoading || slpkExporting}
                  onClick={() => void handleExportSlpk()}
                  className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium text-[11px] transition-colors"
                >
                  {slpkExporting ? 'Exporting .slpk...' : 'Download .SLPK'}
                </button>
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setHudOpen((o) => !o)}
          className="px-2.5 py-0.5 text-[11px] font-medium bg-slate-900/90 text-slate-200 border border-b-0 border-slate-700 rounded-t hover:bg-slate-800 whitespace-nowrap"
        >
          {hudOpen ? '▾ Hide 3D Controls' : '▴ Show 3D Controls'}
        </button>

        {hudOpen && (
          <div className="flex flex-wrap items-center justify-center gap-2.5 px-3 py-2 rounded bg-slate-950/92 border border-slate-700 text-slate-100 text-xs shadow-lg">
            {/* Raster / Google Imagery Overlay Dropdown */}
            <label className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-slate-400 text-[11px]">Overlay</span>
              <select
                value={effectiveOverlay}
                onChange={(e) => setUserOverlayChoice(e.target.value)}
                aria-label="3D Raster Overlay Layer"
                className="max-w-[190px] px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-100 text-[11px]"
              >
                {overlayCapableLayers.length > 0 && (
                  <optgroup label="Loaded Raster / Basemap Layers">
                    {overlayCapableLayers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Built-in 3D Overlays">
                  <option value="google-imagery">Google Imagery (Satellite)</option>
                  <option value="google-hybrid">Google Hybrid (Imagery + Labels)</option>
                  <option value="dem-shader">3DEP Elevation Shader</option>
                </optgroup>
              </select>
            </label>

            {/* Vector Layers Overlay & Elevation/Drape Button */}
            <button
              type="button"
              onClick={() => {
                setSlpkDrawerOpen(false);
                setVectorDrawerOpen((o) => !o);
              }}
              className={`px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap transition-colors ${
                vectorDrawerOpen
                  ? 'bg-emerald-600 text-white border-emerald-500'
                  : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
              }`}
              title="Configure 3D Vector Layers (Drape on Terrain vs Use Layer Elevation)"
            >
              Vectors ({activeVectorCount}/{vectorLayers.length}) {vectorDrawerOpen ? '▾' : '▴'}
            </button>

            {/* DEM Resolution slider (Scaled Down -> Full Native 1m Detail) */}
            <label
              className="flex items-center gap-1.5 border-l border-slate-700 pl-2.5 whitespace-nowrap"
              title={activeResTier.hint}
            >
              <span className="text-slate-400 text-[11px]">DEM Res</span>
              <input
                type="range"
                min={0}
                max={DEM_RES_TIERS.length - 1}
                step={1}
                value={demResTier}
                onChange={(e) => setDemResTier(Number(e.target.value))}
                aria-label="DEM Resolution"
                className="w-20 accent-emerald-500"
              />
              <span className="font-mono tabular-nums text-[11px] min-w-[4.2rem]">
                {activeResTier.label} {activeResTier.size}²
              </span>
            </label>

            {/* Vertical exaggeration slider */}
            <label className="flex items-center gap-1.5 border-l border-slate-700 pl-2.5 whitespace-nowrap">
              <span className="text-slate-400 text-[11px]">Z-Scale</span>
              <input
                type="range"
                min={0.5}
                max={4.5}
                step={0.1}
                value={verticalExaggeration}
                onChange={(e) => onVerticalExaggerationChange(Number(e.target.value))}
                className="w-20 accent-emerald-500"
              />
              <span className="font-mono tabular-nums w-8 text-[11px]">
                {verticalExaggeration.toFixed(1)}×
              </span>
            </label>

            {/* Fly-to Bookmarks */}
            {bookmarks.length > 0 && (
              <div className="flex items-center gap-1.5 border-l border-slate-700 pl-2.5">
                <span className="text-slate-400 text-[11px] whitespace-nowrap">Fly-to:</span>
                {bookmarks.slice(0, 3).map((bm) => (
                  <button
                    key={bm.id}
                    type="button"
                    onClick={() => onSelectBookmark(bm)}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] whitespace-nowrap"
                  >
                    {bm.name.split(' ')[0]}
                  </button>
                ))}
              </div>
            )}

            {/* Export 3D Scene to .SLPK */}
            <div className="border-l border-slate-700 pl-2.5">
              <button
                type="button"
                disabled={!demGrid}
                onClick={() => {
                  setVectorDrawerOpen(false);
                  if (!slpkDrawerOpen) setSlpkLayerName(projectName);
                  setSlpkStatus(null);
                  setSlpkDrawerOpen((o) => !o);
                }}
                title="Export the 3D terrain mesh, draped texture, visible 3D vectors, and profile overlays as an Esri I3S Scene Layer Package (.slpk)"
                className={`px-2.5 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap transition-colors disabled:opacity-40 ${
                  slpkDrawerOpen
                    ? 'bg-emerald-600 text-white border-emerald-500'
                    : 'bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border-emerald-500/60'
                }`}
              >
                Export .SLPK {slpkDrawerOpen ? '▾' : '▴'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
