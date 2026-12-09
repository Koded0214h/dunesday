/**
 * The maps. Each one is a circuit (control points, named sections and set pieces), a height field,
 * the colours of its ground and rock, and its sky and light. The rest of the game reads `MAP`, the
 * map this page was loaded with: picking another map saves the choice and reloads, so every system
 * builds once, from one map, exactly as before.
 *
 *   arrakis   — the deep desert at golden hour (the original)
 *   shattered — a broken planet at dusk: shattered crust under a ringed sky, fallen ring
 *               megastructures, toppled towers, floating debris, a broken moon still raining down,
 *               sorcerers' portals in awkward spots, and a leviathan out of the sky instead of a worm
 */
export type MapId = 'arrakis' | 'shattered';

export interface Section {
  a: number; b: number; // control-point positions (fractional, may wrap)
  name: string;
  tip?: string; // banner subtitle
  rock?: number; // rock style if this section is safe ground
  walls?: boolean;
  gauntlet?: boolean; // a hard stretch: get through it without a scrape and the Fremen notice
  rough?: number; // how much of the raw terrain the road keeps (0 = smoothed flat)
}

export interface TrackDef {
  /** Control points. `w` = half width there (default HALF_TRACK). */
  cps: { x: number; z: number; w?: number }[];
  sections: Section[];
  /** Bumps added to the road profile after smoothing. `at` is a control-point position. */
  kickers: { at: number; h: number; len: number }[];
  whoops: { at: number; count: number; h: number; len: number; gap: number } | null;
  /** A raised spine with steep falls either side. */
  ridge: { a: number; b: number; h: number } | null;
  /** A lip, then a gap in the floor. Fall in and you're out. */
  chasm: { at: number; gap: number; depth: number; lip: number; lipLen: number };
  chasmName: string;
  pads: { at: number; lat: number }[];
  geysers: { at: number; lat: number }[];
  water: number[];
  /** Rows of boulders blocking alternate halves of the road. */
  slalom: [number, number] | null;
}

/**
 * A sorcerer's portal: a ring of sparks somewhere awkward (past a ramp lip, over a gap, up a crater rim,
 * sideways behind the boulders). Get through it and you come out further on, boosting.
 */
export interface PortalDef {
  name: string;
  /** Control-point position, metres right of the centreline, and height of the ring's centre above the ground. */
  at: number; lat: number; h: number;
  /** Radians the ring is turned from facing along the track (sideways rings make you swing in). */
  turn?: number;
  /** Ring radius (m). */
  r?: number;
  /** Where you come out: a control-point position, on the road, facing along it. */
  exit: number;
}

export interface Hazards {
  /** Stretches (control-point positions) where pieces of the moon come down on the road, and how often (s). */
  meteors: { a: number; b: number; every: [number, number] }[];
  /** Seconds between strikes anywhere else on the course (0 = never). */
  meteorStray: number;
  /** Stretches where gravity is weaker (g = fraction of normal). */
  lowGrav: { a: number; b: number; g: number }[];
  portals: PortalDef[];
}

/** Every word the game uses for the creature and the resources, so each world speaks its own language. */
export interface Words {
  creature: string; // the hunter, as a name in a shout
  creatureShort: string; // "THE WORM"
  creatureLow: string; // "The worm"
  sign: string; // the HUD's danger meter
  signAlert: string; // it's hunting you
  breach: string; // it struck
  safe: string; // banner under a safe section's name
  open: string; // banner under an open section's name
  water: string; waterOut: string;
  spice: string; spiceRush: string; spiceBlow: string;
  honour: string;
  thumper: string; plantKey: string; plantTap: string; thumperRock: string;
  comes: string; heldRock: string;
  hooked: string; hookedAuto: string; hookedEarned: string;
  ride: string; rides: string; // toast for the rider / for everyone else (prefixed with the name)
  escaped: string; gotYou: string; gotThem: string; // gotThem is prefixed to the driver's name
  fellInto: string;
  brand: [string, string] | null; // the lobby's kicker and tag line (null: the page's own)
}

type Noise = (x: number, y: number) => number;
export interface Noises { n1: Noise; n2: Noise; n3: Noise }

export interface MapDef {
  id: MapId;
  name: string;
  tag: string;
  track: TrackDef;
  /** Raw ground height, no road. */
  height(n: Noises, x: number, z: number): number;
  /** The far horizon (beyond ~1 km), blended in from `height`. Default: low rolling ground. */
  far?(n: Noises, x: number, z: number): number;
  /** Ground colours for the terrain shader (sRGB hex). */
  ground: {
    sandLo: string; sandHi: string; lee: string; crest: string; stain: string; flow: string;
    road: string; lane: string; pebble: string; slabA: string; slabB: string; strewnA: string; strewnB: string; canyonFloor: string;
    /** Dried, cracked crust across the open ground. */
    cracks: boolean;
  };
  /** Rock strata (shared by the terrain and every rock prop). */
  rock: { foot: string; mid: string; top: string; bed: string; pale: string };
  sky: {
    kind: 'arrakis' | 'dusk';
    sunDir: [number, number, number];
    sun: string; sunIntensity: number;
    fog: string; fogDensity: number;
    hemiSky: string; hemiGround: string; hemiIntensity: number;
    envIntensity: number;
    exposure: number;
  };
  /** Dust kicked up by cars and worms. */
  dust: { sand: string; dark: string; pale: string };
  tyreTint: string;
  /** What hunts you on the open ground. */
  creature: 'worm' | 'leviathan';
  words: Words;
  hazards: Hazards | null;
  /** Broken bedrock instead of sand (the terrain shader's other ground). */
  shard?: { plateA: string; plateB: string; dust: string; dustDeep: string; seam: string; road: string; rune: string; molten: string };
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Arrakis: "The Arrakeen Run" — from the spaceport out into the deep desert and back.
// The hard parts: the False Wall switchbacks, the boulder slalom in the Broken Land, the ramps and
// razor ridge of Habbanya out in the rim mountains, the Red Chasm jump, and the Shield Wall chicanes.
// ---------------------------------------------------------------------------

const ARRAKIS: MapDef = {
  id: 'arrakis',
  name: 'ARRAKIS',
  tag: 'The deep desert at golden hour',
  track: {
    cps: [
      { x: -40, z: 300, w: 13 }, // 0  start / finish
      { x: 60, z: 302, w: 13 },
      { x: 150, z: 292 },
      { x: 222, z: 266 },
      { x: 300, z: 272 }, // 4  False Wall switchbacks: up the face of the Great Dune
      { x: 350, z: 246, w: 13 }, // 5  hairpin
      { x: 324, z: 208 },
      { x: 258, z: 206 },
      { x: 222, z: 178, w: 13 }, // 8  hairpin
      { x: 252, z: 146 },
      { x: 312, z: 140 }, // 10 the summit
      { x: 328, z: 92 }, // 11 the Leap
      { x: 312, z: 20, w: 13 },
      { x: 300, z: -45 },
      { x: 285, z: -110 }, // 14 the Broken Land: worm graveyard and boulder slalom
      { x: 332, z: -148 }, // 15 Habbanya Ridge: out into the rim mountains
      { x: 376, z: -196, w: 11 },
      { x: 382, z: -252, w: 9 },
      { x: 344, z: -300, w: 8 }, // 18 the razor ridge
      { x: 285, z: -322, w: 10 }, // 19 the Red Chasm
      { x: 228, z: -312, w: 13 },
      { x: 176, z: -298, w: 14 }, // 21 Sietch Tabr
      { x: 120, z: -296, w: 13 },
      { x: 86, z: -258, w: 9 }, // 23 Shield Wall Pass: the chicanes
      { x: 44, z: -218, w: 8.5 },
      { x: 0, z: -250, w: 8.5 },
      { x: -42, z: -216, w: 8.5 },
      { x: -82, z: -238, w: 9.5 },
      { x: -130, z: -178 },
      { x: -200, z: -150, w: 13 }, // 29 spice flats
      { x: -265, z: -110, w: 13 },
      { x: -300, z: -40 },
      { x: -306, z: 40 }, // 32 the whoops
      { x: -300, z: 120 },
      { x: -280, z: 190 }, // 34 ruins bend
      { x: -235, z: 258, w: 13 },
      { x: -160, z: 298, w: 13 },
    ],
    sections: [
      { a: 35.6, b: 1.3, name: 'ARRAKEEN SPACEPORT', rock: 1 },
      { a: 2, b: 3.7, name: 'THE MINOR ERG' },
      { a: 3.8, b: 11.9, name: 'THE FALSE WALL', tip: 'SWITCHBACKS · THEN THE LEAP', gauntlet: true },
      { a: 12.2, b: 15.0, name: 'THE BROKEN LAND', tip: 'ROCK · MIND THE BOULDERS', rock: 2, gauntlet: true },
      { a: 15.1, b: 18.95, name: 'HABBANYA RIDGE', tip: 'RAMPS · STAY ON THE RIDGE', rough: 0.3, gauntlet: true },
      { a: 19.0, b: 20.5, name: 'THE RED CHASM', tip: 'FULL SPEED · JUMP IT', rock: 3, walls: true },
      { a: 20.6, b: 22.6, name: 'SIETCH TABR' },
      { a: 22.8, b: 27.6, name: 'SHIELD WALL PASS', tip: 'CHICANES · BRAKE OR BOUNCE', rock: 3, walls: true, gauntlet: true },
      { a: 27.8, b: 31.1, name: 'THE BLED' },
      { a: 31.2, b: 33.5, name: 'TANZEROUFT' },
      { a: 33.7, b: 35.5, name: 'OLD TESTING STATION', rock: 1 },
    ],
    kickers: [
      { at: 11.35, h: 4.2, len: 38 }, // the Leap: off the summit of the Great Dune
      { at: 15.6, h: 3.4, len: 30 }, // Habbanya ramps: spaced so each lands on the level, not into the next slope
      { at: 16.9, h: 3.8, len: 32 },
      { at: 35.55, h: 2.4, len: 26 }, // through the ruined gate
    ],
    whoops: { at: 31.75, count: 4, h: 1.35, len: 13, gap: 19 },
    ridge: { a: 18.1, b: 18.8, h: 6 },
    chasm: { at: 19.5, gap: 24, depth: 11, lip: 3.2, lipLen: 18 },
    chasmName: 'THE RED CHASM',
    pads: [
      { at: 0.55, lat: 0 }, { at: 10.45, lat: 0 }, { at: 19.1, lat: 0 },
      { at: 22.45, lat: 3 }, { at: 27.6, lat: 0 }, { at: 29.2, lat: -5 }, { at: 30.3, lat: 5 },
    ],
    geysers: [
      { at: 28.6, lat: -5 }, { at: 29.65, lat: 6 }, { at: 30.6, lat: -2 }, { at: 29.1, lat: 26 }, { at: 30.1, lat: -30 },
    ],
    water: [6.9, 21.0, 31.0],
    slalom: [13.6, 14.85],
  },
  /**
   * Raw dune field. Transverse dunes with a gentle windward face and a steep slip face, wavering
   * crests, a big rolling base, the Great Dune and the mountains of sand at the rim.
   */
  height({ n1, n2, n3 }, x, z) {
    const ca = Math.cos(0.6), sa = Math.sin(0.6);
    const u = x * ca + z * sa, v = -x * sa + z * ca; // u runs downwind
    let h = 9 * n1(x / 420, z / 420) + 4 * n2(x / 170, z / 170);
    // transverse dunes
    const warp = 0.55 * n3(u / 260, v / 260) + 0.12 * Math.sin(v / 47 + n1(v / 90, u / 300) * 2);
    const w = u / 92 + warp;
    const s = w - Math.floor(w);
    const prof = s < 0.72 ? smoothstep(0, 0.72, s) : 1 - smoothstep(0.72, 1, s) ** 0.8;
    const amp = 3.5 + 5.5 * (n2(v / 210 + 3, u / 500) * 0.5 + 0.5);
    h += amp * prof;
    // smaller dunelets riding on top
    const w2 = u / 31 + 0.8 * n1(u / 80, v / 60);
    const s2 = w2 - Math.floor(w2);
    h += 0.9 * (s2 < 0.7 ? smoothstep(0, 0.7, s2) : 1 - smoothstep(0.7, 1, s2));
    h += 0.35 * n2(x / 9, z / 9);
    // the Great Dune the track climbs
    h += 27 * Math.exp(-(((x - 300) / 95) ** 2 + ((z - 150) / 120) ** 2));
    // star-dune mountains at the rim
    const d = Math.hypot(x, z);
    h += smoothstep(360, 500, d) * 38 * (0.55 + 0.45 * n2(x / 90, z / 90));
    return h;
  },
  ground: {
    sandLo: '#d4a272', sandHi: '#efcb9e', lee: '#b5744a', crest: '#f6dcb0', stain: '#b8582c', flow: '#f8e2bc',
    road: '#bf9670', lane: '#9a7552', pebble: '#6a4c34', slabA: '#bfa585', slabB: '#9c8064', strewnA: '#a68a6c', strewnB: '#c9ad8a', canyonFloor: '#c47a48',
    cracks: false,
  },
  rock: { foot: '#8e4a2c', mid: '#b8683a', top: '#d2ad84', bed: '#6f5646', pale: '#b8ab98' },
  sky: {
    kind: 'arrakis',
    sunDir: [-0.55, 0.3, 0.4],
    sun: '#ffc890', sunIntensity: 3.4,
    fog: '#dbb894', fogDensity: 0.0024,
    hemiSky: '#bcd2ff', hemiGround: '#c9844c', hemiIntensity: 0.35,
    envIntensity: 0.85,
    exposure: 1.0,
  },
  dust: { sand: '#d9a467', dark: '#b07a45', pale: '#ecc996' },
  tyreTint: '#7a4a26',
  creature: 'worm',
  words: {
    creature: 'SHAI-HULUD', creatureShort: 'THE WORM', creatureLow: 'The worm',
    sign: 'WORMSIGN', signAlert: 'WORMSIGN!', breach: 'SHAI-HULUD!',
    safe: 'ROCK · SHAI-HULUD CANNOT FOLLOW', open: 'OPEN SAND · WALK WITHOUT RHYTHM',
    water: 'WATER', waterOut: 'DEHYDRATED',
    spice: 'SPICE', spiceRush: 'SPICE RUSH!', spiceBlow: 'SPICE BLOW!',
    honour: 'HONOUR',
    thumper: 'THUMPER', plantKey: 'FULL HONOUR: PRESS T TO PLANT THE THUMPER', plantTap: 'FULL HONOUR: TAP THUMPER WHEN READY',
    thumperRock: 'THUMPERS NEED OPEN SAND, NOT ROCK',
    comes: 'SHAI-HULUD COMES', heldRock: 'GET BACK ON THE SAND · IT CAN\'T REACH YOU ON ROCK',
    hooked: 'HOOKED!', hookedAuto: 'YOUR HOOKS BIT · RIDE SHAI-HULUD', hookedEarned: 'THE WATER OF LIFE IS YOURS · RIDE SHAI-HULUD',
    ride: 'WATER OF LIFE: RIDE SHAI-HULUD!', rides: 'RIDES SHAI-HULUD!',
    escaped: 'ESCAPED THE WORM', gotYou: 'THE WORM GOT YOU', gotThem: 'The worm got',
    fellInto: 'the Red Chasm',
    brand: null,
  },
  hazards: null,
};

// ---------------------------------------------------------------------------
// Shattered World: a dead world at dusk. From the Citadel Steps under the Great Arch of the fallen
// ring, through the graveyard of toppled towers, round the crashed starship, down the Rift and over
// its fissure, across the fresh craters of the moonfall, along the causeway under the floating
// debris of the Gravity Well, and back through the chicanes of the Last Hall.
// ---------------------------------------------------------------------------

const ihash = (ix: number, iz: number, k: number) => {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(k, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/**
 * Crust plates: every Voronoi cell (size P metres) a slab of bedrock, lifted (up to `lift` m) and
 * tilted about its own centre. Across a crack the two slabs meet over a couple of metres, so the edge
 * reads as broken rock without being a wall a car pops up; a narrow groove runs along every crack.
 */
function plates(x: number, z: number, P: number, lift: number, tilt: number) {
  const fx = x / P, fz = z / P;
  const ix = Math.floor(fx), iz = Math.floor(fz);
  let d1 = 1e9, d2 = 1e9, h1 = 0, h2 = 0;
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    const cx = ix + dx, cz = iz + dz;
    const ox = cx + 0.1 + 0.8 * ihash(cx, cz, 1), oz = cz + 0.1 + 0.8 * ihash(cx, cz, 2);
    const ex = fx - ox, ez = fz - oz;
    const d = ex * ex + ez * ez;
    const a = ihash(cx, cz, 3) * Math.PI * 2;
    const heave = ihash(cx, cz, 6) > 0.86 ? 2.6 : 1; // now and then one is shoved up on edge
    const hp = lift * heave * (ihash(cx, cz, 5) - 0.35) + (Math.cos(a) * ex + Math.sin(a) * ez) * P * tilt * heave * (0.3 + 0.7 * ihash(cx, cz, 4));
    if (d < d1) { d2 = d1; h2 = h1; d1 = d; h1 = hp; } else if (d < d2) { d2 = d; h2 = hp; }
  }
  const e = (Math.sqrt(d2) - Math.sqrt(d1)) * P; // ~ twice the distance to the crack, in metres
  const k = smoothstep(0, 1.8, e);
  return (h1 + h2) * 0.5 * (1 - k) + h1 * k - 0.45 * (1 - smoothstep(0, 1.1, e));
}

/** Impact craters: [x, z, radius, depth]. The moonfall ones are fresh, near the road. */
export const SHATTERED_CRATERS: [number, number, number, number][] = [
  [-40, -60, 105, 13], // the great basin in the middle: the fallen ring lies in it
  [-130, -248, 20, 5], [-196, -250, 16, 4.5], [-238, -186, 22, 5.5], [-244, -112, 15, 4], [-330, -255, 30, 7],
  [-180, -372, 26, 6], [120, 40, 34, 6], [80, 190, 22, 4], [200, -230, 18, 4], [-100, 160, 28, 5],
];

const SHATTERED: MapDef = {
  id: 'shattered',
  name: 'SHATTERED WORLD',
  tag: 'A dead world at dusk',
  track: {
    cps: [
      { x: -50, z: 286, w: 13 }, // 0  start / finish: the Citadel Steps
      { x: 34, z: 290, w: 13 },
      { x: 118, z: 281 },
      { x: 193, z: 256 }, // 3  the Fallen Ring: fast sweepers
      { x: 252, z: 210 },
      { x: 290, z: 147 },
      { x: 302, z: 76 }, // 6  under the Great Arch
      { x: 294, z: 8 },
      { x: 269, z: -50 }, // 8  the Tower Graveyard
      { x: 227, z: -101 },
      { x: 210, z: -160 },
      { x: 231, z: -214, w: 11 }, // 11 the slab jump
      { x: 277, z: -252, w: 11 },
      { x: 311, z: -302, w: 12 }, // 13 the Crash Site hairpin
      { x: 277, z: -349, w: 13 },
      { x: 210, z: -336 },
      { x: 151, z: -302 }, // 16 the Rift
      { x: 92, z: -277, w: 10 },
      { x: 34, z: -269, w: 10 }, // 18 the fissure
      { x: -25, z: -277, w: 11 },
      { x: -84, z: -302 }, // 20 Moonfall
      { x: -151, z: -319 },
      { x: -218, z: -294 },
      { x: -269, z: -244 },
      { x: -294, z: -176 },
      { x: -290, z: -109 },
      { x: -252, z: -59 }, // 26 the Gravity Well
      { x: -210, z: -17 },
      { x: -193, z: 42, w: 9 }, // 28 the causeway
      { x: -218, z: 101, w: 10 },
      { x: -269, z: 143 },
      { x: -290, z: 202 }, // 31 the Last Hall: chicanes
      { x: -252, z: 244, w: 9 },
      { x: -210, z: 218, w: 8.5 },
      { x: -168, z: 252, w: 8.5 },
      { x: -126, z: 277, w: 10 },
      { x: -92, z: 290, w: 12 },
    ],
    sections: [
      { a: 35.6, b: 1.3, name: 'THE CITADEL STEPS', rock: 1 },
      { a: 1.5, b: 3.8, name: 'THE DEAD ROAD' },
      { a: 3.9, b: 7.6, name: 'THE FALLEN RING', tip: 'FLAT OUT · UNDER THE GREAT ARCH' },
      { a: 7.8, b: 12.6, name: 'THE TOWER GRAVEYARD', tip: 'RUBBLE · THEN THE SLAB JUMP', rock: 2, gauntlet: true },
      { a: 12.8, b: 15.4, name: 'THE CRASH SITE', tip: 'HAIRPIN · MIND THE WRECKAGE' },
      { a: 15.6, b: 19.6, name: 'THE RIFT', tip: 'CANYON · JUMP THE FISSURE', rock: 3, walls: true, gauntlet: true },
      { a: 19.8, b: 25.5, name: 'MOONFALL', tip: 'IT\'S STILL COMING DOWN · DODGE THE RINGS' },
      { a: 25.6, b: 30.2, name: 'THE GRAVITY WELL', tip: 'LOW GRAVITY · DON\'T FLOAT OFF THE CAUSEWAY', rough: 0.25, gauntlet: true },
      { a: 30.4, b: 35.4, name: 'THE LAST HALL', tip: 'CHICANES · BRAKE OR BOUNCE', rock: 3, walls: true, gauntlet: true },
    ],
    kickers: [
      { at: 6.95, h: 2.6, len: 28 }, // out from under the arch
      { at: 11.15, h: 4.0, len: 34 }, // the slab jump
      { at: 26.7, h: 3.4, len: 30 }, // Gravity Well ramps, either side of the causeway
      { at: 29.35, h: 3.6, len: 30 },
    ],
    whoops: { at: 20.7, count: 4, h: 1.4, len: 13, gap: 19 }, // crater rims across the road
    ridge: { a: 27.6, b: 28.5, h: 6 },
    chasm: { at: 18.35, gap: 24, depth: 11, lip: 3.2, lipLen: 18 },
    chasmName: 'THE FISSURE',
    pads: [
      { at: 0.55, lat: 0 }, { at: 5.0, lat: 0 }, { at: 14.6, lat: 0 }, { at: 18.0, lat: 0 },
      { at: 22.0, lat: -4 }, { at: 24.8, lat: 4 }, { at: 30.0, lat: 0 },
    ],
    geysers: [
      { at: 22.6, lat: -5 }, { at: 23.4, lat: 6 }, { at: 24.2, lat: -2 }, { at: 23.0, lat: 26 }, { at: 24.0, lat: -30 },
    ],
    water: [4.5, 14.8, 25.8],
    slalom: [8.8, 10.4],
  },
  /**
   * The crust of a broken planet: plates of bedrock, each heaved and tilted on its own, with ochre
   * dust drifted over the flats, fresh craters along Moonfall and the great basin in the middle, and
   * at the rim the crust thrust up into walls of tilted shards.
   */
  height({ n1, n2, n3 }, x, z) {
    let h = 5 * n1(x / 460, z / 460) + 1.6 * n2(x / 150, z / 150);
    h += plates(x, z, 58, 3.4, 0.06);
    h += 0.5 * plates(x + 300, z - 170, 19, 1.3, 0.03); // smaller fractures inside the big plates
    // craters: a bowl and a raised rim
    for (const [cx, cz, r, depth] of SHATTERED_CRATERS) {
      const dx = x - cx, dz = z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 > (r * 1.8) ** 2) continue;
      const u = Math.sqrt(d2) / r;
      if (u < 1) h -= depth * (1 - u * u) ** 2;
      h += depth * 0.32 * Math.exp(-(((u - 1) / 0.26) ** 2));
    }
    // grit and rubble
    h += 0.35 * n2(x / 9, z / 9) + 0.18 * n3(x / 4.5, z / 4.5);
    // the rim: the crust shoved up into broken, tilted shards
    const d = Math.hypot(x, z);
    const rim = smoothstep(370, 520, d);
    if (rim > 0) {
      const ridged = 1 - Math.abs(n2(x / 130, z / 130));
      h += rim * (22 * ridged * ridged * ridged + Math.max(0, plates(x - 90, z + 40, 44, 30, 0.42) + 6));
    }
    return h;
  },
  /** Broken crust all the way to the horizon: tilted slabs and sharp ridges. */
  far({ n1, n2 }, x, z) {
    const r1 = 1 - Math.abs(n2(x / 700, z / 700));
    const r2 = 1 - Math.abs(n1(x / 300 + 5, z / 300));
    return 14 + 44 * r1 ** 4 + 12 * r2 ** 3 + 9 * n1(x / 1400, z / 1400);
  },
  ground: {
    sandLo: '#6f6458', sandHi: '#8f7c64', lee: '#4a443f', crest: '#a08a6c', stain: '#5a3a28', flow: '#a89070',
    road: '#3e3c41', lane: '#2c2b2f', pebble: '#1f1e21', slabA: '#5a5860', slabB: '#45434a', strewnA: '#4c4a50', strewnB: '#6e6a68', canyonFloor: '#5e5650',
    cracks: true,
  },
  shard: {
    plateA: '#4b4a52', plateB: '#6d6761', dust: '#a07c52', dustDeep: '#7c5d3e', seam: '#18171a',
    road: '#36353b', rune: '#40d6ff', molten: '#ff6a1a',
  },
  rock: { foot: '#38363c', mid: '#55525a', top: '#8c8479', bed: '#48443f', pale: '#88847f' },
  sky: {
    kind: 'dusk',
    sunDir: [-0.84, 0.1, 0.53],
    sun: '#ffb070', sunIntensity: 2.9,
    fog: '#a3845a', fogDensity: 0.0027,
    hemiSky: '#6e98ad', hemiGround: '#6a4a30', hemiIntensity: 0.62,
    envIntensity: 0.75,
    exposure: 1.05,
  },
  dust: { sand: '#8e8272', dark: '#5a5249', pale: '#b9ab95' },
  tyreTint: '#1f1c1a',
  creature: 'leviathan',
  words: {
    creature: 'THE LEVIATHAN', creatureShort: 'THE LEVIATHAN', creatureLow: 'The leviathan',
    sign: 'LEVIATHAN', signAlert: 'LEVIATHAN OVERHEAD!', breach: 'IT DIVES!',
    safe: 'COVER · THE LEVIATHAN CANNOT DIVE HERE', open: 'OPEN GROUND · WATCH THE SKY',
    water: 'OXYGEN', waterOut: 'OUT OF AIR',
    spice: 'AETHER', spiceRush: 'AETHER RUSH!', spiceBlow: 'AETHER VENT!',
    honour: 'VALOR',
    thumper: 'BEACON', plantKey: 'FULL VALOR: PRESS T TO LIGHT THE BEACON', plantTap: 'FULL VALOR: TAP BEACON WHEN READY',
    thumperRock: 'BEACONS NEED OPEN SKY, NOT COVER',
    comes: 'THE LEVIATHAN COMES', heldRock: 'GET BACK IN THE OPEN · IT CAN\'T DIVE INTO COVER',
    hooked: 'GRAPPLED!', hookedAuto: 'YOUR GRAPPLE BIT · RIDE THE LEVIATHAN', hookedEarned: 'THE SKY IS YOURS · RIDE THE LEVIATHAN',
    ride: 'RIDE THE LEVIATHAN!', rides: 'RIDES THE LEVIATHAN!',
    escaped: 'ESCAPED THE LEVIATHAN', gotYou: 'THE LEVIATHAN GOT YOU', gotThem: 'The leviathan got',
    fellInto: 'the Fissure',
    brand: ['THE SHATTERED WORLD · DUSK', 'Race the dead world · Dodge the moonfall · Ride the leviathan'],
  },
  hazards: {
    meteors: [{ a: 19.8, b: 25.5, every: [1.1, 2.0] }], // Moonfall: it's still coming down
    meteorStray: 9,
    lowGrav: [{ a: 25.9, b: 30.0, g: 0.42 }], // the Gravity Well
    portals: [
      // hovering off the left of the Great Arch ramp: take the ramp wide, flat out
      { name: 'THE ARCH GATE', at: 7.1, lat: -9.5, h: 3.4, r: 3.0, exit: 8.5 },
      // standing sideways at the edge of the boulder slalom: thread the rocks and swing in
      { name: 'THE GRAVEYARD GAP', at: 10.0, lat: 9.5, h: 3.6, turn: 1.0, r: 3.4, exit: 12.2 },
      // out on the rough inside of the Crash Site hairpin, side-on to the road
      { name: 'THE WRECK RING', at: 13.6, lat: 17, h: 3.8, turn: 1.3, r: 3.6, exit: 15.1 },
      // over the Fissure, tight against the canyon wall: jump the gap on the wrong side of the road
      { name: 'THE FISSURE GATE', at: 18.52, lat: -8.2, h: 4.0, r: 2.8, exit: 20.5 },
      // up on a crater rim beside Moonfall, where the strikes come down
      { name: 'THE CRATER RIM', at: 22.4, lat: -20, h: 3.8, turn: 0.6, r: 3.6, exit: 24.6 },
      // high over the Gravity Well ramp: only a low-gravity leap reaches it
      { name: 'THE SKY GATE', at: 27.05, lat: 6.5, h: 10.5, r: 3.8, exit: 29.8 },
    ],
  },
};

export const MAPS: Record<MapId, MapDef> = { arrakis: ARRAKIS, shattered: SHATTERED };
export const MAP_ORDER: MapId[] = ['arrakis', 'shattered'];

const KEY = 'dunesday-map';
function pick(): MapDef {
  const q = new URLSearchParams(location.search).get('map');
  if (q && q in MAPS) return MAPS[q as MapId];
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
  return saved && saved in MAPS ? MAPS[saved as MapId] : ARRAKIS;
}

/** The map this page was built with. */
export const MAP: MapDef = pick();

/** Remember a map for the next load (the caller reloads). */
export function saveMap(id: MapId) {
  try { localStorage.setItem(KEY, id); } catch { /* private mode */ }
}
