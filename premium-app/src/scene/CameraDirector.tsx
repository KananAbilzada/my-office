// Overview: orbit controls + animated presets. Virtual Life: follows the player's rig.
// Switching modes flies the camera smoothly instead of cutting.
import { TEAM, EAST_END } from '../myoffice/wing';
const ROOM0 = TEAM.rooms[0];
const ROOM_MID = ROOM0 ? (ROOM0.minX + ROOM0.maxX) / 2 : 6;
import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import * as THREE from 'three';
import { useOffice, type CameraPreset } from '../store/useOffice';
import { findShot, shotAt } from './shots';
import { shotCamera, agentBodies } from '../world/runtime';
import { roomAt, FLOOR } from '../world/layout';
import { RENDER } from './RenderController';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const EXTRA = EAST_END - 20;
export const PRESETS: Record<CameraPreset, { pos: THREE.Vector3; look: THREE.Vector3 }> = {
  // further back when the building has grown to the east
  overview: { pos: V(5 + EXTRA / 2, 46 + EXTRA * 0.8, 22 + EXTRA * 0.35), look: V(5 + EXTRA / 2, 0, -1) },
  // the whole east side of the building (the team rooms, from the old game room down to the back wall)
  workspace: { pos: V(11.25, 27, 21), look: V(11.25, 0.5, -0.5) },
  meeting: { pos: V(-15, 11, 0.5), look: V(-15, 0.8, -10) },
  manager: { pos: V(-6.2, 11, 0.5), look: V(-6.2, 0.8, -10) },
  lounge: { pos: V(-3.8, 11, 19.5), look: V(-3.8, 0.8, 6.0) },
  kitchen: { pos: V(-15, 10, 11), look: V(-15, 0.8, 1.2) },
  // My Office: the first team room
  security: { pos: V(ROOM_MID, 12, 17), look: V(ROOM_MID, 0.8, 5) },
};

export function CameraDirector() {
  const mode = useOffice((s) => s.mode);
  const style = useOffice((s) => s.cameraStyle);
  const preset = useOffice((s) => s.preset);
  const nonce = useOffice((s) => s.presetNonce);
  const { camera, gl } = useThree();
  const controls = useRef<OrbitControlsImpl | null>(null);
  const flight = useRef<{ pos: THREE.Vector3; look: THREE.Vector3 } | null>(null);
  const curLook = useRef(PRESETS.overview.look.clone());
  const lifeBlend = useRef(0);
  const shotId = useOffice((s) => s.shot);
  const shotClock = useRef(0);
  // Focused on someone/something (clicked): left drag orbits 360° around it. Otherwise left drag is the hand tool.
  const [orbit, setOrbitState] = useState(false);
  const orbitRef = useRef(false);
  const setOrbit = (v: boolean) => { if (orbitRef.current !== v) { orbitRef.current = v; setOrbitState(v); } };

  useEffect(() => { shotClock.current = 0; if (!shotId) shotCamera.active = false; }, [shotId]);

  useMemo(() => { camera.userData.rig = { pos: camera.position.clone(), look: curLook.current.clone() }; }, [camera]);

  useEffect(() => {
    lifeBlend.current = 0;
    setOrbit(false);
    if (mode === 'overview') flight.current = PRESETS[preset];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    setOrbit(false);
    if (mode === 'overview') flight.current = PRESETS[preset];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);

  // My Office: fly in close to whoever was clicked (an agent where they are right now, or a point)
  const focus = useOffice((s) => s.focus);
  useEffect(() => {
    if (!focus || mode !== 'overview' || shotId) return;
    const b = focus.id ? agentBodies[focus.id] : undefined;
    const x = b?.x ?? focus.x, z = b?.z ?? focus.z;
    if (x === undefined || z === undefined) return;
    // come in from the middle of their room, so the walls near them never block the view
    const room = roomAt(x, z);
    const cx = room ? (room.minX + room.maxX) / 2 : 0, cz = room ? (room.minZ + room.maxZ) / 2 : 0;
    let dx = cx - x, dz = cz - z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) { dx = 0; dz = 1; } else { dx /= len; dz /= len; }
    flight.current = { pos: V(x + dx * 3.8, 6.2, z + dz * 3.8), look: V(x, 0.8, z) };
    setOrbit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n]);

  // Keep the orbit target continuous when the controls (re)mount.
  useEffect(() => {
    if (mode === 'overview' && controls.current) {
      controls.current.target.copy(curLook.current);
      controls.current.update();
    }
  }, [mode]);

  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05);
    if (mode === 'life') {
      const cam = camera as THREE.PerspectiveCamera;
      if (RENDER?.fov && cam.fov !== RENDER.fov) { cam.fov = RENDER.fov; cam.updateProjectionMatrix(); }
      const rig = camera.userData.rig as { pos: THREE.Vector3; look: THREE.Vector3 };
      lifeBlend.current = Math.min(1, lifeBlend.current + dt / 1.3);
      const settled = lifeBlend.current >= 1;
      const k = settled ? (style === 'first' ? 1 : 1 - Math.exp(-dt * 16)) : 1 - Math.exp(-dt * (1.5 + 8 * lifeBlend.current));
      camera.position.lerp(rig.pos, k);
      curLook.current.lerp(rig.look, settled && style === 'first' ? 1 : k);
      camera.lookAt(curLook.current);
      return;
    }
    const c = controls.current;
    const shot = shotId ? findShot(shotId) : undefined;
    if (shot) {
      shotClock.current += dtRaw;
      const cam = camera as THREE.PerspectiveCamera;
      const fov = RENDER?.fov ?? shot.fov ?? 45;
      if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
      const { pos, look, done } = shotAt(shot, shotClock.current);
      camera.position.copy(pos);
      camera.lookAt(look);
      curLook.current.copy(look);
      Object.assign(shotCamera, { active: true, x: pos.x, z: pos.z, rot: Math.atan2(look.x - pos.x, look.z - pos.z) });
      if (done) {
        shotCamera.active = false;
        if (cam.fov !== (RENDER?.fov ?? 45)) { cam.fov = RENDER?.fov ?? 45; cam.updateProjectionMatrix(); }
        flight.current = null;
        if (c) { c.target.copy(look); c.update(); }
        useOffice.getState().playShot(null);
      }
      return;
    }
    if (flight.current && c) {
      const k = 1 - Math.exp(-dt * 3);
      camera.position.lerp(flight.current.pos, k);
      c.target.lerp(flight.current.look, k);
      c.update();
      if (camera.position.distanceTo(flight.current.pos) < 0.05 && c.target.distanceTo(flight.current.look) < 0.05) flight.current = null;
    }
    if (c) {
      // hand-drag must not carry the view off the building: keep the target over the floor
      const x = THREE.MathUtils.clamp(c.target.x, FLOOR.minX - 2, FLOOR.maxX + 2);
      const z = THREE.MathUtils.clamp(c.target.z, FLOOR.minZ - 2, FLOOR.maxZ + 6);
      if (x !== c.target.x || z !== c.target.z) {
        camera.position.x += x - c.target.x; camera.position.z += z - c.target.z;
        c.target.x = x; c.target.z = z;
        c.update();
      }
      curLook.current.copy(c.target);
      // zoomed far back out from the focused spot: back to the hand tool
      if (orbitRef.current && !flight.current && camera.position.distanceTo(c.target) > 16) setOrbit(false);
    }
  });

  // Hand tool: grab cursor over the office, and a drag never counts as a click on a person or object.
  useEffect(() => {
    if (mode !== 'overview') return;
    const canvas = gl.domElement;
    const body = document.body;
    body.classList.add('hand-pan');
    let start: { x: number; y: number } | null = null;
    let moved = false;
    const down = (e: PointerEvent) => {
      if (e.target !== canvas) return;
      start = { x: e.clientX, y: e.clientY }; moved = false;
      if (e.button === 0) body.classList.add('hand-panning');
    };
    const move = (e: PointerEvent) => {
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5) moved = true;
    };
    const up = () => { start = null; body.classList.remove('hand-panning'); };
    const click = (e: MouseEvent) => {
      if (moved && e.target === canvas) { e.stopPropagation(); e.preventDefault(); }
      moved = false;
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('click', click, true);
      body.classList.remove('hand-pan', 'hand-panning');
    };
  }, [mode, gl]);

  if (mode !== 'overview') return null;
  return (
    <OrbitControls
      ref={controls as never}
      makeDefault
      enabled={!shotId}
      enableDamping
      dampingFactor={0.08}
      maxPolarAngle={1.42}
      minDistance={3}
      maxDistance={80 + EXTRA}
      // hand tool: left drag (one finger) walks across the floor, right drag / two fingers turn, wheel zooms;
      // while focused on someone the buttons swap, so left drag looks around them 360°
      screenSpacePanning={false}
      panSpeed={1.1}
      mouseButtons={orbit
        ? { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
        : { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }}
      touches={orbit
        ? { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }
        : { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE }}
      onStart={() => { flight.current = null; }}
    />
  );
}
