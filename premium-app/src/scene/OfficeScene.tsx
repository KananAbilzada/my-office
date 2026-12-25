import { Suspense, useEffect, useMemo } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer } from '@react-three/drei';
import { EffectComposer, N8AO, Bloom, Vignette, ToneMapping, HueSaturation, BrightnessContrast } from '@react-three/postprocessing';
import { ToneMappingMode } from 'postprocessing';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useOffice } from '../store/useOffice';
import { Office } from './Office';
import { Agents } from './Agents';
import { Player } from './Player';
import { Npcs } from './Npcs';
import { CameraDirector, PRESETS } from './CameraDirector';
import { FOOTPRINT } from '../world/layout';
import { TEAM, EAST_END } from '../myoffice/wing';
import { RENDER, RenderController } from './RenderController';
import { PERF_SHOT, PerfProbe } from './PerfProbe';
import { FrameLimiter } from './FrameLimiter';
import { INSIDE, insideIntensity, insideLight } from './inside';

/** Warm room lights, like ceiling lamps: [x, z, intensity, distance]. */
// Few, wide lights: every point light costs something on every pixel.
const ROOM_LIGHTS: [number, number, number, number][] = [
  [-15, -10, 22, 12], [-6.2, -10, 18, 10], [2.5, -10, 22, 13], [15, -10, 20, 12],
  [-15, 1.2, 20, 11], [-15, 10, 20, 11], [-4, 5, 28, 15],
  [7.5, 6, 26, 14], [15, 6, 26, 14], [0, 12.5, 9, 6],
  // one in the middle of every team room added to the east
  ...TEAM.rooms.filter((r) => r.dx).map((r): [number, number, number, number] => [(r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2, 34, 16]),
];
/** How much further east than the original 40 m the building reaches (the sun's shadow box and the fog grow with it). */
const EXTRA = EAST_END - 20;

/** The sun/moon shadows only change when the building does, so draw them a few times after loading, not every frame. */
function StaticShadows() {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    gl.shadowMap.autoUpdate = false;
    const timers = [300, 1500, 4000].map((t) => setTimeout(() => { gl.shadowMap.needsUpdate = true; }, t));
    return () => { timers.forEach(clearTimeout); gl.shadowMap.autoUpdate = true; };
  }, [gl]);
  return null;
}

/**
 * Keep the depth buffer precise from far away. With a fixed 0.1 m near plane, a camera pulled
 * far back has so little depth precision left that ambient occlusion draws light/dark bands
 * across the floors, and they slide around as the view moves. Nothing sits above ~10 m, so the
 * near plane can grow with the camera's height; at eye level it stays 0.1 m.
 */
function NearPlane() {
  useFrame(({ camera }) => {
    const near = Math.min(20, Math.max(0.1, (camera.position.y - 10) * 0.5));
    if (Math.abs(camera.near - near) > 0.05) {
      camera.near = near;
      camera.updateProjectionMatrix();
    }
  });
  return null;
}

/**
 * An invisible roof: it renders nothing but blocks the sun, so sunlight only reaches the
 * floor through the windows (and their blinds) — the warm striped light of a real office.
 */
function ShadowRoof() {
  // one plane per block of the building (main block and east wing), merged so it stays one draw call
  const geometry = useMemo(() => mergeGeometries(FOOTPRINT.map((b) => new THREE.PlaneGeometry(b.maxX - b.minX + 0.6, b.maxZ - b.minZ + 0.6)
    .rotateX(-Math.PI / 2).translate((b.minX + b.maxX) / 2, 3.02, (b.minZ + b.maxZ) / 2)))!, []);
  return (
    <mesh geometry={geometry} castShadow>
      <meshBasicMaterial colorWrite={false} depthWrite={false} side={THREE.DoubleSide} />
    </mesh>
  );
}

export function OfficeScene() {
  const select = useOffice((s) => s.select);
  const mode = useOffice((s) => s.mode);
  const inside = useOffice((s) => insideLight(s.mode, s.shot));
  // My Office: light graphics (Settings ⚙) skips ambient occlusion and bloom and draws at 1× pixels
  const lite = useOffice((s) => s.lite);
  return (
    <Canvas
      shadows={{ type: THREE.PCFSoftShadowMap }}
      dpr={RENDER ? RENDER.dpr : lite ? 1 : [1, 1.5]}
      // stepped by hand: RenderController for video, FrameLimiter otherwise (capped frame rate)
      frameloop="never"
      style={RENDER ? { position: 'fixed', left: 0, top: 0, width: RENDER.w, height: RENDER.h } : undefined}
      camera={{ position: PRESETS.overview.pos.toArray(), fov: 45, near: 0.1, far: 220 }}
      gl={{ antialias: false, toneMapping: THREE.NoToneMapping, stencil: false, preserveDrawingBuffer: !!RENDER }}
      onCreated={(state) => { if (import.meta.env.DEV) (window as unknown as { __r3f: unknown }).__r3f = state; }}
      onPointerMissed={() => { if (mode === 'overview') select(null); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* evening: dark outside, the office lit warm from inside */}
      <color attach="background" args={['#0b1222']} />
      <fog attach="fog" args={['#0b1222', 60 + EXTRA, 150 + EXTRA]} />

      <hemisphereLight args={['#4a5f8f', '#2a1d14']} intensity={inside ? INSIDE.hemisphere : 0.6} />
      <ambientLight intensity={inside ? INSIDE.ambient : 0.1} color="#ffe2c2" />
      {/* moonlight */}
      <directionalLight
        position={[22, 30, 18]}
        intensity={0.75}
        color="#a9bcff"
        castShadow
        shadow-mapSize={[4096, 4096]}
        shadow-camera-left={-34}
        shadow-camera-right={34 + EXTRA * 0.7}
        shadow-camera-top={30}
        shadow-camera-bottom={-30 - EXTRA * 0.6}
        shadow-camera-near={1 - EXTRA}
        shadow-camera-far={110}
        shadow-bias={-0.0003}
        shadow-normalBias={0.03}
        shadow-radius={4}
      />
      <ShadowRoof />
      {/* inside, the lamps reach the corners too (see inside.ts) */}
      {ROOM_LIGHTS.map(([x, z, i, d], k) => (
        <pointLight key={k} position={[x, 2.7, z]} intensity={inside ? insideIntensity(i, 2.7) : i} distance={inside ? d * INSIDE.reach : d} decay={inside ? INSIDE.decay : 2} color="#ffcf98" />
      ))}

      <Environment resolution={256} frames={1}>
        <Lightformer form="rect" intensity={0.7} color="#ffd9b0" position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[20, 10, 1]} />
        <Lightformer form="rect" intensity={0.4} color="#ffb47a" position={[-12, 3, 0]} rotation-y={Math.PI / 2} scale={[10, 4, 1]} />
        <Lightformer form="rect" intensity={0.3} color="#7f95d6" position={[12, 3, 0]} rotation-y={-Math.PI / 2} scale={[10, 4, 1]} />
      </Environment>

      <Office />
      <Suspense fallback={null}>
        <Agents />
        <Npcs />
        <Player />
      </Suspense>
      <CameraDirector />
      {RENDER && <RenderController />}
      {PERF_SHOT && <PerfProbe />}
      {!RENDER && <FrameLimiter />}

      <StaticShadows />
      <NearPlane />
      <EffectComposer multisampling={2}>
        {/* at eye level a 1.1 m occlusion radius turns every corner brown, so inside it is tighter and lighter */}
        {!lite && <N8AO aoRadius={inside ? INSIDE.ao.radius : 1.1} intensity={inside ? INSIDE.ao.intensity : 2.6} distanceFalloff={1.2} color="#3a2414" halfRes quality="medium" />}
        {!lite && <Bloom intensity={0.35} luminanceThreshold={0.82} luminanceSmoothing={0.2} mipmapBlur />}
        <HueSaturation saturation={0.08} />
        <BrightnessContrast brightness={0.02} contrast={0.08} />
        <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
        <Vignette offset={0.28} darkness={0.5} />
      </EffectComposer>
    </Canvas>
  );
}
