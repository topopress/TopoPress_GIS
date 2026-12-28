import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Bookmark, GISLayer, LonLat, TerrainShaderMode } from '../gis/types';
import { computeTerrainDerivatives, sampleSyntheticElevationM } from '../gis/elevation';

interface TerrainViewport3DProps {
  layers: GISLayer[];
  center: LonLat;
  zoom: number;
  isDarkTheme: boolean;
  verticalExaggeration: number;
  onVerticalExaggerationChange: (v: number) => void;
  bookmarks: Bookmark[];
  activeBookmark: Bookmark | null;
  profileLine: [LonLat, LonLat] | null;
  onSelectBookmark: (bm: Bookmark) => void;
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

const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();

export const TerrainViewport3D: React.FC<TerrainViewport3DProps> = ({
  layers,
  center,
  zoom,
  isDarkTheme,
  verticalExaggeration,
  onVerticalExaggerationChange,
  bookmarks,
  activeBookmark,
  profileLine,
  onSelectBookmark,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const [mode3D, setMode3D] = useState<'terrain' | 'globe'>('terrain');
  const [hudOpen, setHudOpen] = useState(true);
  const [webglError, setWebglError] = useState<string | null>(null);

  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const terrainGroupRef = useRef<THREE.Group | null>(null);
  const globeGroupRef = useRef<THREE.Group | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const flyGoalRef = useRef<{ pos: THREE.Vector3; look: THREE.Vector3 } | null>(null);

  // Extract active raster shader mode for 3D coloring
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

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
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
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minDistance = 4;
    controls.maxDistance = 65;
    controls.target.set(0, 1.4, 0);
    controlsRef.current = controls;

    // 3-point warm/cool outdoor studio rig
    const hemi = new THREE.HemisphereLight(0xcbe2ff, 0x3b352c, 0.72);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1dc, 1.55);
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
    const globeGroup = new THREE.Group();
    globeGroup.visible = false;
    scene.add(terrainGroup);
    scene.add(globeGroup);
    terrainGroupRef.current = terrainGroup;
    globeGroupRef.current = globeGroup;

    // Build orbital 3D Earth Globe (composite multi-part: core sphere + graticule wireframe + atmosphere rim + Buchanan County beacon)
    const globeRadius = 6.2;
    const globeGeo = new THREE.SphereGeometry(globeRadius, 48, 32);
    const globeTexCanvas = document.createElement('canvas');
    globeTexCanvas.width = 512;
    globeTexCanvas.height = 256;
    const gctx = globeTexCanvas.getContext('2d')!;
    const grad = gctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#dbeafe');
    grad.addColorStop(0.14, '#1e3a5f');
    grad.addColorStop(0.5, '#0f2942');
    grad.addColorStop(0.86, '#1e3a5f');
    grad.addColorStop(1, '#e2e8f0');
    gctx.fillStyle = grad;
    gctx.fillRect(0, 0, 512, 256);
    // Procedural continents & Appalachian relief bands
    gctx.fillStyle = '#365947';
    const blobs = [
      [125, 78, 56, 36], // North America
      [162, 165, 28, 42], // South America
      [272, 74, 42, 26], // Europe
      [285, 138, 36, 44], // Africa
      [365, 82, 68, 38], // Asia
      [416, 178, 28, 20], // Australia
    ];
    blobs.forEach(([x, y, rx, ry]) => {
      gctx.beginPath();
      gctx.ellipse(x, y, rx, ry, 0.2, 0, Math.PI * 2);
      gctx.fill();
    });
    // Lat/lon graticule on texture
    gctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    gctx.lineWidth = 1;
    for (let x = 0; x <= 512; x += 32) {
      gctx.beginPath();
      gctx.moveTo(x, 0);
      gctx.lineTo(x, 256);
      gctx.stroke();
    }
    for (let y = 0; y <= 256; y += 32) {
      gctx.beginPath();
      gctx.moveTo(0, y);
      gctx.lineTo(512, y);
      gctx.stroke();
    }
    const globeTex = new THREE.CanvasTexture(globeTexCanvas);
    globeTex.colorSpace = THREE.SRGBColorSpace;
    globeTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    const globeMesh = new THREE.Mesh(
      globeGeo,
      new THREE.MeshStandardMaterial({
        map: globeTex,
        roughness: 0.65,
        metalness: 0.08,
      })
    );
    globeGroup.add(globeMesh);

    const atmoMesh = new THREE.Mesh(
      new THREE.SphereGeometry(globeRadius * 1.035, 36, 24),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.12,
        depthWrite: false,
      })
    );
    globeGroup.add(atmoMesh);

    // Buchanan County, VA pin on 3D Globe (37.28°N, -82.10°W)
    const latRad = (37.278 * Math.PI) / 180;
    const lonRad = (-82.102 * Math.PI) / 180;
    const phi = Math.PI / 2 - latRad;
    const theta = lonRad + Math.PI;
    const bx = -globeRadius * Math.sin(phi) * Math.cos(theta);
    const by = globeRadius * Math.cos(phi);
    const bz = globeRadius * Math.sin(phi) * Math.sin(theta);

    const pinGroup = new THREE.Group();
    const pinStem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.02, 0.8, 12),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3, metalness: 0.6 })
    );
    pinStem.position.y = 0.4;
    const pinHead = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 16, 16),
      new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.2, metalness: 0.25 })
    );
    pinHead.position.y = 0.85;
    pinGroup.add(pinStem, pinHead);
    pinGroup.position.set(bx, by, bz);
    pinGroup.lookAt(bx * 2, by * 2, bz * 2);
    pinGroup.rotateX(Math.PI / 2);
    globeGroup.add(pinGroup);

    // On-demand render scheduler (strictly following Three.js skill for software WebGL safety)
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
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.dispose();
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

  // Toggle Terrain Block vs Orbital Globe mode
  useEffect(() => {
    if (!terrainGroupRef.current || !globeGroupRef.current) return;
    terrainGroupRef.current.visible = mode3D === 'terrain';
    globeGroupRef.current.visible = mode3D === 'globe';
    if (mode3D === 'globe') {
      flyGoalRef.current = {
        pos: _targetPos.set(-10, 8, 12).clone(),
        look: _targetLook.set(0, 0, 0).clone(),
      };
    } else {
      flyGoalRef.current = {
        pos: _targetPos.set(16, 13.5, 19).clone(),
        look: _targetLook.set(0, 1.4, 0).clone(),
      };
    }
    requestRenderRef.current();
  }, [mode3D]);

  // Fly to bookmark smoothly
  useEffect(() => {
    if (!activeBookmark || mode3D !== 'terrain') return;
    const rad = (activeBookmark.heading3D * Math.PI) / 180;
    const dist = 19;
    const height = 10 + (activeBookmark.pitch3D / 90) * 10;
    flyGoalRef.current = {
      pos: new THREE.Vector3(Math.cos(rad) * dist, height, Math.sin(rad) * dist),
      look: new THREE.Vector3(0, 1.6, 0),
    };
    requestRenderRef.current();
  }, [activeBookmark, mode3D]);

  // Rebuild 3D Terrain Mesh + Draped Vector Overlays + Line of Sight Ray
  useEffect(() => {
    const group = terrainGroupRef.current;
    if (!group) return;

    // Dispose prior geometries/materials cleanly
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    }

    const spanDeg = Math.max(0.012, 0.08 * Math.pow(2, 13.4 - zoom));
    const minLon = center[0] - spanDeg * 0.65;
    const maxLon = center[0] + spanDeg * 0.65;
    const minLat = center[1] - spanDeg * 0.5;
    const maxLat = center[1] + spanDeg * 0.5;

    const worldSize = 22;
    const segs = 76;
    const geo = new THREE.PlaneGeometry(worldSize, worldSize, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const elevScale = 0.011 * verticalExaggeration;
    const baseElevM = 285;

    const lonLatToWorld = (lon: number, lat: number, yOffset = 0): THREE.Vector3 => {
      const tx = (lon - minLon) / (maxLon - minLon);
      const tz = 1 - (lat - minLat) / (maxLat - minLat);
      const wx = (tx - 0.5) * worldSize;
      const wz = (tz - 0.5) * worldSize;
      const elev = sampleSyntheticElevationM(lon, lat);
      const wy = Math.max(0.05, (elev - baseElevM) * elevScale) + yOffset;
      return new THREE.Vector3(wx, wy, wz);
    };

    const tmpColor = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i);
      const wz = pos.getZ(i);
      const tx = wx / worldSize + 0.5;
      const tz = wz / worldSize + 0.5;
      const lon = minLon + tx * (maxLon - minLon);
      const lat = maxLat - tz * (maxLat - minLat);
      const d = computeTerrainDerivatives(lon, lat, 315, 44, 1.6);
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
        // Hypsometric Appalachian relief tint
        const t = Math.max(0, Math.min(1, (d.elevationM - 300) / 440));
        if (t < 0.35) tmpColor.setRGB(0.22 + t * 0.5, 0.46 + t * 0.35, 0.3 + t * 0.1);
        else if (t < 0.7) tmpColor.setRGB(0.45 + (t - 0.35) * 0.6, 0.56 - (t - 0.35) * 0.18, 0.34);
        else tmpColor.setRGB(0.68 + (t - 0.7) * 0.5, 0.58 + (t - 0.7) * 0.55, 0.48 + (t - 0.7) * 0.65);
      }

      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.04,
      flatShading: false,
    });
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
    const basePlinth = new THREE.Mesh(new THREE.BoxGeometry(worldSize, 0.4, worldSize), skirtMat);
    basePlinth.position.y = -0.22;
    group.add(basePlinth);

    // Drape visible vector layers onto the 3D terrain surface
    for (const layer of layers) {
      if (!layer.visible || layer.kind !== 'vector' || !layer.features) continue;
      const baseColor = new THREE.Color(layer.symbology?.strokeColor ?? '#10b981');

      for (const f of layer.features) {
        if (f.geometry.type === 'LineString') {
          const pts = (f.geometry.coordinates as LonLat[]).map(([lon, lat]) =>
            lonLatToWorld(lon, lat, 0.09)
          );
          if (pts.length >= 2) {
            const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
            const lineMat = new THREE.LineBasicMaterial({ color: baseColor });
            group.add(new THREE.Line(lineGeo, lineMat));
          }
        } else if (f.geometry.type === 'Polygon') {
          const ring = (f.geometry.coordinates as LonLat[][])[0] ?? [];
          const pts = ring.map(([lon, lat]) => lonLatToWorld(lon, lat, 0.11));
          if (pts.length >= 3) {
            const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
            const lineMat = new THREE.LineBasicMaterial({ color: baseColor });
            group.add(new THREE.Line(lineGeo, lineMat));
          }
        } else if (f.geometry.type === 'Point') {
          const [lon, lat] = f.geometry.coordinates as LonLat;
          if (lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat) {
            const p = lonLatToWorld(lon, lat, 0);
            // Composite 3-part survey monument beacon (base disk + mast + prism head)
            const beacon = new THREE.Group();
            const base = new THREE.Mesh(
              new THREE.CylinderGeometry(0.18, 0.22, 0.08, 12),
              new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7, metalness: 0.3 })
            );
            const mast = new THREE.Mesh(
              new THREE.CylinderGeometry(0.04, 0.04, 0.55, 10),
              new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.65 })
            );
            mast.position.y = 0.28;
            const head = new THREE.Mesh(
              new THREE.OctahedronGeometry(0.15, 0),
              new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.25, metalness: 0.5 })
            );
            head.position.y = 0.62;
            beacon.add(base, mast, head);
            beacon.position.copy(p);
            group.add(beacon);
          }
        }
      }
    }

    // Draw Line-of-Sight ray if an elevation profile line is active
    if (profileLine) {
      const p0 = lonLatToWorld(profileLine[0][0], profileLine[0][1], 0.25);
      const p1 = lonLatToWorld(profileLine[1][0], profileLine[1][1], 0.25);
      const losGeo = new THREE.BufferGeometry().setFromPoints([p0, p1]);
      const losMat = new THREE.LineBasicMaterial({ color: 0xf97316 });
      group.add(new THREE.Line(losGeo, losMat));
    }

    requestRenderRef.current();
  }, [layers, center[0], center[1], zoom, verticalExaggeration, shaderMode, isDarkTheme, profileLine]);

  if (webglError) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-900 text-slate-300 p-6 text-center">
        <p className="text-sm font-medium">{webglError}</p>
        <p className="text-xs text-slate-400 mt-1">Switch to 2D Map mode in the toolbar to continue editing.</p>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full overflow-hidden select-none">
      {/* Dedicated WebGL canvas mount — isolated from React HUD siblings */}
      <div ref={mountRef} className="w-full h-full" />

      {/* Minimal top-left mode label (no backdrop-blur over WebGL) */}
      <div className="absolute top-3 left-3 z-10 px-2.5 py-1 rounded bg-slate-950/85 border border-slate-700 text-slate-100 text-xs font-mono tabular-nums">
        {mode3D === 'terrain' ? `3D Terrain · ${verticalExaggeration.toFixed(1)}× Exaggeration` : '3D Orbital Globe · WGS84'}
      </div>

      {/* Collapsible Unified Bottom Control Dock */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[94%]">
        <button
          type="button"
          onClick={() => setHudOpen((o) => !o)}
          className="px-2.5 py-0.5 text-[11px] font-medium bg-slate-900/90 text-slate-200 border border-b-0 border-slate-700 rounded-t hover:bg-slate-800 whitespace-nowrap"
        >
          {hudOpen ? '▾ Hide 3D Controls' : '▴ Show 3D Controls'}
        </button>

        {hudOpen && (
          <div className="flex flex-wrap items-center gap-3 px-3.5 py-2 rounded bg-slate-950/92 border border-slate-700 text-slate-100 text-xs shadow-lg">
            {/* Terrain vs Globe switch */}
            <div className="flex items-center bg-slate-900 border border-slate-700 rounded p-0.5">
              <button
                type="button"
                onClick={() => setMode3D('terrain')}
                className={`px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${
                  mode3D === 'terrain' ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                3D Terrain
              </button>
              <button
                type="button"
                onClick={() => setMode3D('globe')}
                className={`px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${
                  mode3D === 'globe' ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                3D Globe
              </button>
            </div>

            {/* Vertical exaggeration slider */}
            {mode3D === 'terrain' && (
              <label className="flex items-center gap-2 whitespace-nowrap">
                <span className="text-slate-400">Z-Scale</span>
                <input
                  type="range"
                  min={0.5}
                  max={4.5}
                  step={0.1}
                  value={verticalExaggeration}
                  onChange={(e) => onVerticalExaggerationChange(Number(e.target.value))}
                  className="w-24 accent-emerald-500"
                />
                <span className="font-mono tabular-nums w-8">{verticalExaggeration.toFixed(1)}×</span>
              </label>
            )}

            {/* Fly-to Bookmarks */}
            {mode3D === 'terrain' && (
              <div className="flex items-center gap-1.5 border-l border-slate-700 pl-3">
                <span className="text-slate-400 whitespace-nowrap">Fly-to:</span>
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
          </div>
        )}
      </div>
    </div>
  );
};
