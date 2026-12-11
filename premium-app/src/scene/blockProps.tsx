// The "demo" design: when the Synty POLYGON Office props are not installed (design().props is false), <Prop>
// draws each prop as a few plain boxes instead — a tidy low-poly blockout of the same office. The boxes come from
// designs/demo/prop-sizes.json (sizes and positions only, measured by scripts/design/prop-sizes.mjs), and the
// colour from the prop's name (floor, wall, glass, desk, chair, monitor, plant...).
import { use, useMemo } from 'react';
import * as THREE from 'three';
import { liveScreen, type Palette, type PropProps, type ScreenImage } from './assets';

/** [cx, cy, cz, sx, sy, sz, kind?, facing?] — see scripts/design/prop-sizes.mjs. */
type Part = [number, number, number, number, number, number, ('glass' | 'screen')?, string?];
interface Entry { size: [number, number, number]; center: [number, number, number]; parts?: Part[]; kids?: string[] }

// Loaded once, only by the demo design (a separate chunk: the Synty design never downloads it).
let sizes: Promise<Record<string, Entry>> | null = null;
const loadSizes = () => (sizes ??= import('../../../designs/demo/prop-sizes.json?raw').then((m) => JSON.parse(m.default) as Record<string, Entry>));

// ---------------------------------------------------------------- what a prop is, from its name
type Look =
  | 'floor' | 'grass' | 'wall' | 'brick' | 'feature' | 'slate' | 'frame' | 'ceiling' | 'door' | 'glass' | 'blinds' | 'blindsShut'
  | 'wood' | 'woodDark' | 'fabric' | 'sofa' | 'leather' | 'metal' | 'plastic' | 'device' | 'screen' | 'plant' | 'pot' | 'white'
  | 'appliance' | 'felt' | 'rug' | 'paper' | 'board' | 'accent' | 'lamp' | 'misc';

const RULES: [RegExp, Look | null][] = [
  // left out: clutter that reads as noise at this level of detail, and things the blockout can't show
  [/Window_Net|Cord_|NetCable|Cable(Tray)?_|Ducting|Streamer|Bunting|Balloon|Party_Hat|Pen_|Pencil|Toast_|Donut_(Choc|Cream)|Sandwich|Napkins|Cd_|Dvd_|PoolBall|PoolCue|Minigolf_Ball|Wep_/, null],
  [/^SM_Bld_Floor_Grass|Hedge|GardenEdge/, 'grass'],
  [/^SM_Bld_Floor_/, 'floor'],
  [/Ceiling|Roof|WeatherCover|Awning/, 'ceiling'],
  [/Blinds_(Closed|Down)/, 'blindsShut'],
  [/Blinds/, 'blinds'],
  [/^SM_Bld_Wall_Glass|^SM_Bld_Glass_Door|Pillar_Metal|Elevator_01_Door|Stairs_Railing/, 'frame'],
  [/FeatureWall_Wood/, 'feature'],
  [/FeatureWall/, 'slate'],
  [/Wall_Brick|Pillar_Exterior/, 'brick'],
  [/^SM_Bld_(Wall|Pillar|Elevator|Stairs)/, 'wall'],
  [/^SM_Bld_Door/, 'door'],
  [/Rug_/, 'rug'],
  [/Monitor|TV_|Television|Laptop|Computer_Tower|Console_|Arcade|Projector(?!Screen)|Server_|Modem|Keyboard|Mouse(?!pad)|Phone|Speaker|Radio|Camera|Card_Scanner|Keypad|VCR|Typewriter|Calculator|Controller|Joystick|HDD/, 'device'],
  [/Plant|Tree|Flowers|Bush|Fern|Cactus/, 'plant'],
  [/Fridge|Microwave|Kettle|Toaster|CoffeeMachine|Coffee_Machine|Blender|Vending|WaterCooler|Sink|Toilet|Urinal|HandDryer|Dispenser|Oven|Dishwasher/, 'appliance'],
  [/Kitchen_Counter|Kitchen_Cabinet|Counter/, 'white'],
  [/PoolTable|TableFootball|Minigolf_Green|TableTennis/, 'felt'],
  [/Couch|Sofa|BeanBag|Beanbag|Ottoman|Outdoor_Seat/, 'sofa'],
  [/Chair|Stool|Bench|Seat/, 'fabric'],
  [/Desk(?!lamp)|Table|Reception/, 'wood'],
  [/Shelf|Bookcase|Cabinet|Drawer|Locker|Cubical|CubicalWall|Filing|Partition|Pallet|Crate|Stalls/, 'woodDark'],
  [/Lamp|Light/, 'lamp'],
  [/Whiteboard|ProjectorScreen|Blackboard|Darkboard|CorkBoard|Presentation|Chart|Board/, 'board'],
  [/Paper|Book|Folder|Magazine|NotePad|Clipboard|Certificate|Poster|Picture|Sign|Painting|Frame/, 'paper'],
  [/CardboardBox|Box_|Bin_|Briefcase|Bag/, 'accent'],
  [/Fire_|Extinguisher|Cup_|Mug|Bottle|Clock|Socket|Switch|Detector|Vent|Aircon|Fan_/, 'plastic'],
];
const lookOf = (full: string): Look | null => {
  for (const [re, look] of RULES) if (re.test(full)) return look;
  return 'misc';
};

const BASE: Record<Look, { color: string; rough?: number; metal?: number; opacity?: number; emissive?: string }> = {
  floor: { color: '#cbbfae' },
  grass: { color: '#86a96a' },
  wall: { color: '#ebe6dc' },
  brick: { color: '#b9826a' },
  feature: { color: '#a9815c' },
  slate: { color: '#5f6670' },
  frame: { color: '#5c636d', rough: 0.5, metal: 0.3 },
  ceiling: { color: '#e4e4e2' },
  door: { color: '#c7a47d' },
  glass: { color: '#bcd8e6', rough: 0.1, opacity: 0.28 },
  blinds: { color: '#f1efe9', opacity: 0.45 },
  blindsShut: { color: '#ece9e1', opacity: 0.9 },
  wood: { color: '#c49a6c' },
  woodDark: { color: '#8d6e52' },
  fabric: { color: '#55657a' },
  sofa: { color: '#5f8190' },
  leather: { color: '#3f3631' },
  metal: { color: '#4a4f57', rough: 0.45, metal: 0.4 },
  plastic: { color: '#d7d9dc' },
  device: { color: '#2b2f36', rough: 0.5 },
  screen: { color: '#0f1724', rough: 0.3, emissive: '#3a6c9a' },
  plant: { color: '#5d9a52' },
  pot: { color: '#d7d2c8' },
  white: { color: '#eeeeea' },
  appliance: { color: '#d9dde1', rough: 0.4, metal: 0.15 },
  felt: { color: '#3f8a5c' },
  rug: { color: '#8a8fa8' },
  paper: { color: '#f3f0e8' },
  board: { color: '#f7f7f4' },
  accent: { color: '#c29a63' },
  lamp: { color: '#fff4dc', emissive: '#ffe7b0' },
  misc: { color: '#b4b8bf' },
};

/**
 * Synty paints each room's floors and walls with one of twelve palettes; here a palette nudges the colour
 * (hue, lightness) so neighbouring rooms still read apart.
 */
const TINT: Record<Palette, [number, number, number]> = {
  '01': [0, 0, 0], '01B': [0.02, 0, -0.04], '01C': [-0.02, 0.02, 0.03],
  '02': [0.5, -0.05, -0.08], '02B': [0.55, 0, -0.04], '02C': [0.45, -0.05, 0.02],
  '03': [-0.06, 0.05, -0.02], '03B': [-0.04, 0.02, 0.04], '03C': [0.08, 0, -0.06],
  '04': [0.3, -0.08, -0.1], '04B': [0.62, -0.05, 0], '04C': [0.15, 0, 0.04],
};
/** Floors by their kind (the palette only shades them). */
const FLOORS: [RegExp, string][] = [[/Wood/, '#c3b096'], [/Carpet/, '#9ea4ae'], [/Concrete/, '#bdbab4'], [/Tiles/, '#d6d6d2'], [/Panel/, '#b4bac2']];
const TINTED: ReadonlySet<Look> = new Set(['floor', 'wall', 'rug', 'fabric', 'sofa', 'door']);

const materials = new Map<string, THREE.Material>();
function material(look: Look, palette: Palette = '01', variant = 0, base?: string) {
  const tinted = TINTED.has(look) ? palette : '01';
  const key = `${look}:${tinted}:${variant}:${base ?? ''}`;
  let m = materials.get(key);
  if (!m) {
    const b = BASE[look];
    const color = new THREE.Color(base ?? b.color);
    const [dh, ds, dl] = TINT[tinted];
    const hsl = color.getHSL({ h: 0, s: 0, l: 0 });
    // floors and walls only drift a little in hue: no pink offices
    const hue = look === 'floor' ? 0 : look === 'wall' ? dh * 0.2 : dh;
    color.setHSL((hsl.h + hue + variant * 0.13 + 1) % 1, THREE.MathUtils.clamp(hsl.s + ds + (look === 'rug' || look === 'fabric' || look === 'sofa' ? 0.1 : 0), 0, 1), THREE.MathUtils.clamp(hsl.l + dl, 0, 1));
    const s = new THREE.MeshStandardMaterial({ color, roughness: b.rough ?? 0.85, metalness: b.metal ?? 0 });
    if (b.opacity != null) { s.transparent = true; s.opacity = b.opacity; s.depthWrite = false; s.side = THREE.DoubleSide; }
    if (b.emissive) { s.emissive = new THREE.Color(b.emissive); s.emissiveIntensity = look === 'lamp' ? 0.6 : 0.35; }
    s.name = `demo-${key}`;
    materials.set(key, (m = s));
  }
  return m;
}

// ---------------------------------------------------------------- screens
/** A made-up picture for a screen (code, charts, a game), drawn once per kind; Live_* screens use their real canvas. */
const pictures = new Map<string, THREE.Material>();
function screenMaterial(screen: ScreenImage) {
  let m = pictures.get(screen);
  if (m) return m;
  let tex: THREE.Texture;
  if (screen.startsWith('Live_')) tex = liveScreen(screen as 'Live_Soc').texture;
  else {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 288;
    const g = c.getContext('2d')!;
    let seed = [...screen].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7) >>> 0;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const arcade = screen.includes('Arcade');
    g.fillStyle = arcade ? '#1a0b2e' : '#141a24';
    g.fillRect(0, 0, 512, 288);
    if (arcade) {
      for (let i = 0; i < 40; i++) { g.fillStyle = ['#ff5fa2', '#ffd166', '#06d6a0', '#4cc9f0'][i % 4]; g.fillRect(rnd() * 480, rnd() * 260, 16, 16); }
    } else {
      g.fillStyle = '#222b3a';
      g.fillRect(0, 0, 512, 22);
      g.fillRect(0, 22, 96, 266);
      const colors = ['#7aa2f7', '#9ece6a', '#e0af68', '#bb9af7', '#7dcfff', '#c0caf5'];
      for (let y = 34; y < 280; y += 14) {
        let x = 110 + Math.floor(rnd() * 4) * 16;
        const words = 1 + Math.floor(rnd() * 5);
        for (let w = 0; w < words && x < 500; w++) {
          const len = 20 + rnd() * 70;
          g.fillStyle = colors[Math.floor(rnd() * colors.length)];
          g.fillRect(x, y, len, 6);
          x += len + 8;
        }
      }
      for (let y = 34; y < 280; y += 18) { g.fillStyle = '#3b4659'; g.fillRect(10, y, 50 + rnd() * 30, 6); }
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false; // same convention as the live canvases (the plane's UVs are flipped below)
    tex = t;
  }
  m = new THREE.MeshStandardMaterial({ map: tex, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.55, roughness: 0.4 });
  pictures.set(screen, m);
  return m;
}

const box = new THREE.BoxGeometry(1, 1, 1);
/** A screen picture: a plane facing +z with its V flipped (canvases here use flipY = false, like the glTF screens). */
const plane = (() => {
  const g = new THREE.PlaneGeometry(1, 1);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
  return g;
})();
const FACING: Record<string, number> = { '+z': 0, '-z': Math.PI, '+x': Math.PI / 2, '-x': -Math.PI / 2 };

// ---------------------------------------------------------------- one prop
/** Which look a single box of a prop gets: legs and poles of furniture are metal, a plant's pot is a pot. */
function partLook(look: Look, p: Part, e: Entry): Look {
  if (p[6] === 'glass') return 'glass';
  if (p[6] === 'screen') return 'screen';
  const [, cy, , sx, sy, sz] = p;
  const thin = Math.max(sx, sz);
  if ((look === 'wood' || look === 'woodDark' || look === 'fabric' || look === 'sofa' || look === 'lamp') && thin < 0.09 && sy > thin * 2.5) return 'metal';
  if ((look === 'fabric' || look === 'sofa') && cy - sy / 2 < 0.02 && sy < 0.25 && e.size[1] > 0.6) return 'metal';
  if (look === 'plant') {
    const bottom = e.center[1] - e.size[1] / 2;
    if (cy - sy / 2 <= bottom + 0.02 && cy + sy / 2 < bottom + e.size[1] * 0.45) return 'pot';
  }
  return look;
}

function build(full: string, all: Record<string, Entry>, palette: Palette, screen: ScreenImage | undefined, hide: Set<string>) {
  const root = new THREE.Group();
  const add = (name: string) => {
    const e = all[name];
    if (!e || hide.has(name)) return;
    const look = lookOf(name);
    if (!look) return;
    const tiny = Math.max(...e.size) < 0.035;
    if (!tiny) {
      // Variation that does not depend on the palette: each rug and chair model its own colour.
      const num = Number(/_(\d+)/.exec(name)?.[1] ?? 0);
      const variant = look === 'rug' || look === 'accent' || look === 'paper' ? num % 5 : 0;
      for (const p of e.parts ?? []) {
        const pl = partLook(look, p, e);
        const flat = look === 'floor' || look === 'grass';
        const m = new THREE.Mesh(box, material(pl, palette, pl === look ? variant : 0, pl === 'floor' ? FLOORS.find(([re]) => re.test(name))?.[1] : undefined));
        // floors are a single quad at y = 0: give them a little thickness below it; anything else at least 4 mm
        m.position.set(p[0], flat ? p[1] - 0.02 : p[1], p[2]);
        m.scale.set(Math.max(p[3], 0.004), flat ? 0.04 : Math.max(p[4], 0.004), Math.max(p[5], 0.004));
        m.castShadow = pl !== 'glass' && pl !== 'blinds' && !flat;
        m.receiveShadow = true;
        root.add(m);
        if (pl === 'screen' && screen && p[7] && p[7] in FACING) {
          const s = new THREE.Mesh(plane, screenMaterial(screen));
          const dir = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), FACING[p[7]]);
          const half = Math.abs(dir.x) > 0.5 ? p[3] / 2 : p[5] / 2;
          s.position.set(p[0], p[1], p[2]).addScaledVector(dir, half + 0.004);
          s.rotation.y = FACING[p[7]];
          s.scale.set(Math.abs(dir.x) > 0.5 ? p[5] : p[3], p[4], 1);
          root.add(s);
        }
      }
    }
    for (const k of e.kids ?? []) add(k);
  };
  add(full);
  root.userData.prop = true;
  return root;
}

export function BlockProp({ name, position = [0, 0, 0], rot = 0, rotation, scale = 1, palette = '01', screen, hide, ...events }: PropProps) {
  const all = use(loadSizes());
  const full = name.startsWith('SM_') ? name : name.startsWith('B:') ? `SM_Bld_${name.slice(2)}` : `SM_Prop_${name}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const obj = useMemo(() => build(full, all, palette, screen, new Set(hide)), [all, full, palette, screen, hide?.join()]);
  return (
    <group position={position} rotation={rotation ?? [0, rot, 0]} scale={scale} {...events}>
      <primitive object={obj} />
    </group>
  );
}
