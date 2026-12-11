// My Office: the grounds around the building — a calm, modern courtyard built from plain shapes in code
// (no model pack needed, so every design shows the same thing):
//   · the building stands on a pale stone plinth with a tile grid and a thin glowing edge for the evening
//   · a long reflecting pool runs along the front, with stepping stones and two slab benches
//   · raked-gravel circles with boulders on the sand, west and east
//   · rust-coloured (corten) planters with clipped shrubs along the plinth
//   · a round stone patio outside the west glass door
import { useMemo } from 'react';
import * as THREE from 'three';
import { FLOOR } from '../world/layout';

const SAND = '#cdbb98';
const STONE = '#e4ddd0';
const STONE_DARK = '#b9b1a3';
const CORTEN = '#8d4a26';
const SHRUB = '#4d6b3c';
const WATER = '#1d4a5a';
const GLOW = '#ffd9a0';

const PAD = 4; // how far the plinth reaches past the walls (m)
const PLINTH = { minX: FLOOR.minX - PAD, maxX: FLOOR.maxX + PAD, minZ: FLOOR.minZ - PAD, maxZ: FLOOR.maxZ + PAD };
const POOL = { x0: FLOOR.minX + 2, x1: Math.min(FLOOR.maxX, 20) - 2, z: PLINTH.maxZ + 3.2, w: 2.6 };

/** A 1 m tile grid for the plinth, drawn once on a canvas. */
function useTileTexture(w: number, d: number) {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    g.fillStyle = STONE;
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = 'rgba(120,108,92,0.35)';
    g.lineWidth = 3;
    g.strokeRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(w / 1.5, d / 1.5);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }, [w, d]);
}

function Box({ p, s, color, rough = 0.9, metal = 0, glow }: { p: [number, number, number]; s: [number, number, number]; color: string; rough?: number; metal?: number; glow?: boolean }) {
  return (
    <mesh position={p} castShadow={!glow} receiveShadow>
      <boxGeometry args={s} />
      {glow
        ? <meshBasicMaterial color={GLOW} toneMapped={false} />
        : <meshStandardMaterial color={color} roughness={rough} metalness={metal} />}
    </mesh>
  );
}

/** Concentric raked-gravel rings with three boulders in the middle. */
function ZenCircle({ x, z, r = 3.2 }: { x: number; z: number; r?: number }) {
  const rings = [0.35, 0.55, 0.75, 0.95].map((k) => r * k);
  const stones: [number, number, number][] = [[0.0, 0.0, 0.55], [0.7, 0.35, 0.35], [-0.45, 0.6, 0.28]];
  return (
    <group position={[x, 0, z]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.018, 0]} receiveShadow>
        <circleGeometry args={[r, 48]} />
        <meshStandardMaterial color="#e2d8c4" roughness={1} />
      </mesh>
      {rings.map((rr) => (
        <mesh key={rr} rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.012, 0]}>
          <ringGeometry args={[rr - 0.04, rr, 64]} />
          <meshStandardMaterial color="#c9bda5" roughness={1} />
        </mesh>
      ))}
      {stones.map(([sx, sz, s], i) => (
        <mesh key={i} position={[sx * r * 0.4, s * 0.45, sz * r * 0.4]} scale={[s, s * 0.75, s * 0.9]} rotation={[0.2 * i, i, 0]} castShadow>
          <dodecahedronGeometry args={[1, 0]} />
          <meshStandardMaterial color={['#6f6a62', '#85807a', '#5e5a55'][i]} roughness={0.95} flatShading />
        </mesh>
      ))}
    </group>
  );
}

/** A corten planter with a clipped shrub. */
function Planter({ x, z, long = false }: { x: number; z: number; long?: boolean }) {
  const w = long ? 2.4 : 0.9;
  return (
    <group position={[x, 0, z]}>
      <Box p={[0, 0.3, 0]} s={[w, 0.6, 0.9]} color={CORTEN} rough={0.8} metal={0.25} />
      {(long ? [-0.7, 0, 0.7] : [0]).map((dx) => (
        <mesh key={dx} position={[dx, 0.82, 0]} castShadow>
          <sphereGeometry args={[0.42, 12, 10]} />
          <meshStandardMaterial color={SHRUB} roughness={0.9} flatShading />
        </mesh>
      ))}
    </group>
  );
}

export function Grounds() {
  const pw = PLINTH.maxX - PLINTH.minX;
  const pd = PLINTH.maxZ - PLINTH.minZ;
  const cx = (PLINTH.minX + PLINTH.maxX) / 2;
  const cz = (PLINTH.minZ + PLINTH.maxZ) / 2;
  const tiles = useTileTexture(pw, pd);
  const poolLen = POOL.x1 - POOL.x0;
  const poolX = (POOL.x0 + POOL.x1) / 2;

  // planters along the plinth edge, leaving the corners free
  const planters = useMemo(() => {
    const out: { x: number; z: number; long?: boolean }[] = [];
    for (let x = PLINTH.minX + 3; x <= PLINTH.maxX - 3; x += 7) out.push({ x, z: PLINTH.minZ + 1.2, long: true });
    for (let z = PLINTH.minZ + 4; z <= PLINTH.maxZ - 4; z += 6) {
      if (z > 2 && z < 11) continue; // the west patio
      out.push({ x: PLINTH.minX + 1.2, z });
      out.push({ x: PLINTH.maxX - 1.2, z });
    }
    return out;
  }, []);

  return (
    <group>
      {/* sand all around */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.03, 0]} receiveShadow>
        <planeGeometry args={[220, 220]} />
        <meshStandardMaterial color={SAND} roughness={1} />
      </mesh>

      {/* the stone plinth the building stands on, with a glowing edge */}
      <mesh position={[cx, -0.075, cz]} receiveShadow>
        <boxGeometry args={[pw, 0.14, pd]} />
        <meshStandardMaterial map={tiles} roughness={0.85} />
      </mesh>
      <Box p={[cx, -0.02, PLINTH.maxZ + 0.03]} s={[pw, 0.03, 0.05]} color={GLOW} glow />
      <Box p={[cx, -0.02, PLINTH.minZ - 0.03]} s={[pw, 0.03, 0.05]} color={GLOW} glow />
      <Box p={[PLINTH.minX - 0.03, -0.02, cz]} s={[0.05, 0.03, pd]} color={GLOW} glow />
      <Box p={[PLINTH.maxX + 0.03, -0.02, cz]} s={[0.05, 0.03, pd]} color={GLOW} glow />

      {/* the reflecting pool along the front: stone rim, dark still water, stepping stones */}
      <Box p={[poolX, 0.04, POOL.z]} s={[poolLen + 0.6, 0.14, POOL.w + 0.6]} color={STONE_DARK} />
      <mesh position={[poolX, 0.1, POOL.z]} receiveShadow>
        <boxGeometry args={[poolLen, 0.04, POOL.w]} />
        <meshStandardMaterial color={WATER} roughness={0.06} metalness={0.55} />
      </mesh>
      <Box p={[poolX, 0.125, POOL.z - POOL.w / 2 + 0.06]} s={[poolLen, 0.01, 0.04]} color={GLOW} glow />
      {[-0.9, 0, 0.9].map((dz, i) => (
        <mesh key={dz} position={[poolX + (i - 1) * 0.35, 0.14, POOL.z + dz]} castShadow receiveShadow>
          <cylinderGeometry args={[0.38, 0.4, 0.08, 20]} />
          <meshStandardMaterial color={STONE} roughness={0.8} />
        </mesh>
      ))}
      {[POOL.x0 + poolLen * 0.2, POOL.x1 - poolLen * 0.2].map((x) => (
        <group key={x}>
          <Box p={[x, 0.22, POOL.z + POOL.w / 2 + 1.0]} s={[2.4, 0.12, 0.6]} color={STONE} rough={0.7} />
          <Box p={[x - 0.9, 0.1, POOL.z + POOL.w / 2 + 1.0]} s={[0.25, 0.2, 0.5]} color={STONE_DARK} />
          <Box p={[x + 0.9, 0.1, POOL.z + POOL.w / 2 + 1.0]} s={[0.25, 0.2, 0.5]} color={STONE_DARK} />
        </group>
      ))}

      {/* raked-gravel circles on the sand */}
      <ZenCircle x={PLINTH.minX - 5.5} z={-6} r={3.6} />
      <ZenCircle x={PLINTH.maxX + 5.5} z={4} r={3.2} />
      <ZenCircle x={PLINTH.minX - 4.5} z={PLINTH.maxZ + 6} r={2.4} />

      {/* round stone patio outside the west glass door */}
      <mesh position={[FLOOR.minX - 2.2, -0.004, 6.25]} receiveShadow>
        <cylinderGeometry args={[2.0, 2.0, 0.02, 40]} />
        <meshStandardMaterial color={STONE_DARK} roughness={0.8} />
      </mesh>
      <Box p={[FLOOR.minX - 3.4, 0.22, 6.25]} s={[0.55, 0.1, 2.0]} color={STONE} rough={0.7} />
      <Box p={[FLOOR.minX - 3.4, 0.1, 6.25]} s={[0.4, 0.2, 1.6]} color={STONE_DARK} />

      {planters.map((p) => <Planter key={`${p.x},${p.z}`} {...p} />)}
    </group>
  );
}
