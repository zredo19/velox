/**
 * Geometry & deterministic layout builders for the DATA CITY hero scene.
 * Pure three.js math (no DOM; Worker-safe). Scales cleanly across QualityTier 0..3.
 */
import * as THREE from "three";

export const MAX_CLUSTERS = 8;
export const MAX_CITY_POINTS = 108_000;
export const MAX_WIRE_SEGMENTS = 18_000;
export const MAX_PULSE_LINKS = 16;
export const PULSE_SEGS = 14;
export const MAX_DUST_POINTS = 5_200;
export const MAX_RIPPLES = 4;
export const MAX_ANCHORS = 5;

export const CITY_TIER_SCALE: readonly number[] = [0.20, 0.38, 0.65, 1.0];

export interface ClusterMeta {
  index: number;
  cx: number;
  cz: number;
  peakHeight: number;
  footprint: number;
  seed: number;
  primaryTowerX: number;
  primaryTowerZ: number;
  primaryTowerH: number;
}

export interface BuildingDef {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  clusterIdx: number;
  seed: number;
  isHeroTower: boolean;
  hasAntenna: boolean;
  antennaH: number;
  stepTier: number;
}

export interface CityLayout {
  clusters: ClusterMeta[];
  buildings: BuildingDef[];
}

export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates an iconic terraced point-cloud skyline inspired by dense lidar cities:
 * 8 distinct session tower districts arranged around two dark street canyons,
 * rising into a dramatic central-rear skyscraper ridge and cascading forward into
 * densely packed low/mid-rise blocks that fill the foreground.
 */
export function buildCityLayout(): CityLayout {
  const rng = createRng(0xc17da7a);

  // 8 primary session cluster hubs (leaders rear/center, active mid, peripheral low/mid).
  const clusterCenters: ReadonlyArray<[number, number, number]> = [
    [-0.25, -1.55, 2.32], // 0: hero rear-center monolith
    [-1.65, -1.15, 2.02], // 1: rear-left skyscraper group
    [1.35, -1.25, 2.12],  // 2: rear-right skyscraper group
    [-2.55, 0.25, 1.56],  // 3: mid-left terrace
    [0.05, 0.15, 1.72],   // 4: central avenue tower
    [2.35, 0.10, 1.58],   // 5: mid-right district
    [-1.15, 1.45, 1.12],  // 6: foreground left stepped block
    [1.25, 1.35, 1.18],   // 7: foreground right stepped block
  ];

  const clusters: ClusterMeta[] = clusterCenters.map(([cx, cz, peakH], index) => ({
    index,
    cx,
    cz,
    peakHeight: peakH,
    footprint: index < 3 ? 1.05 : 0.95,
    seed: rng(),
    primaryTowerX: cx,
    primaryTowerZ: cz,
    primaryTowerH: peakH,
  }));

  const buildings: BuildingDef[] = [];

  // Place dramatic hero skyscrapers + secondary cluster towers per session district.
  for (let c = 0; c < MAX_CLUSTERS; c++) {
    const cl = clusters[c];
    const heroW = c < 3 ? 0.56 + rng() * 0.24 : 0.44 + rng() * 0.22;
    const heroD = c < 3 ? 0.52 + rng() * 0.22 : 0.42 + rng() * 0.18;
    const heroH = cl.peakHeight;
    buildings.push({
      x: cl.cx,
      z: cl.cz,
      w: heroW,
      d: heroD,
      h: heroH,
      clusterIdx: c,
      seed: rng(),
      isHeroTower: true,
      hasAntenna: true,
      antennaH: 0.42 + rng() * 0.52,
      stepTier: c < 3 ? 2 : 1,
    });

    // Stepped upper crown cap on primary monoliths for authentic skyscraper silhouette.
    if (c < 5) {
      buildings.push({
        x: cl.cx + (rng() - 0.5) * 0.1,
        z: cl.cz + (rng() - 0.5) * 0.1,
        w: heroW * (0.58 + rng() * 0.14),
        d: heroD * (0.58 + rng() * 0.14),
        h: heroH * (1.14 + rng() * 0.08),
        clusterIdx: c,
        seed: rng(),
        isHeroTower: false,
        hasAntenna: c < 3,
        antennaH: 0.55 + rng() * 0.35,
        stepTier: 0,
      });
    }

    // Companion towers tightly flanking each session hub.
    const subCount = c < 3 ? 5 : 4;
    for (let s = 0; s < subCount; s++) {
      const ang = (s / subCount) * Math.PI * 2 + rng() * 0.6;
      const dist = 0.42 + rng() * 0.68;
      let bx = cl.cx + Math.cos(ang) * dist;
      const bz = cl.cz + Math.sin(ang) * dist * 0.85;
      // Carve crisp dark vertical canyon lines between districts.
      if (Math.abs(bx - 0.62) < 0.16) bx += bx < 0.62 ? -0.22 : 0.22;
      if (Math.abs(bx + 0.88) < 0.14) bx += bx < -0.88 ? -0.2 : 0.2;
      const falloff = Math.max(0.32, 1.0 - dist * 0.52);
      const bh = heroH * falloff * (0.58 + rng() * 0.42);
      buildings.push({
        x: bx,
        z: bz,
        w: 0.26 + rng() * 0.28,
        d: 0.26 + rng() * 0.26,
        h: bh,
        clusterIdx: c,
        seed: rng(),
        isHeroTower: false,
        hasAntenna: rng() < 0.34,
        antennaH: 0.25 + rng() * 0.35,
        stepTier: rng() < 0.45 ? 1 : 0,
      });
    }
  }

  // Dense terraced urban fabric extending edge-to-edge so camera feels surrounded by data city.
  const gridCols = 14;
  const gridRows = 11;
  for (let gx = 0; gx < gridCols; gx++) {
    for (let gz = 0; gz < gridRows; gz++) {
      const tx = (gx / (gridCols - 1) - 0.5) * 9.8;
      const tz = (gz / (gridRows - 1) - 0.5) * 7.4 + 0.35;

      // Leave clean dark main avenues / canyon cuts (leading lines to the tall ridge).
      if (Math.abs(tx - 0.62) < 0.20 || Math.abs(tx + 0.88) < 0.16) continue;
      if (Math.abs(tz - 0.72) < 0.14) continue;

      const jx = tx + (rng() - 0.5) * 0.28;
      const jz = tz + (rng() - 0.5) * 0.22;

      // Assign to nearest cluster hub so entire district pulses cohesively with session state.
      let bestC = 0;
      let bestD2 = Infinity;
      for (let c = 0; c < MAX_CLUSTERS; c++) {
        const dx = jx - clusters[c].cx;
        const dz = jz - clusters[c].cz;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestC = c;
        }
      }

      // Skip if right on top of a hero monolith footprint.
      if (bestD2 < 0.12) continue;

      // Skyline envelope: high ridge toward the rear-center, stepped lower terraces in front.
      const ridgeFalloff = Math.exp(-(jx * jx) * 0.085 - Math.pow(jz + 1.15, 2) * 0.11);
      const slopeBias = Math.max(0.18, 1.0 - Math.max(0, jz - 0.2) * 0.28);
      const h = (0.28 + ridgeFalloff * 1.95 + rng() * 0.65) * slopeBias;

      buildings.push({
        x: jx,
        z: jz,
        w: 0.24 + rng() * 0.30,
        d: 0.24 + rng() * 0.28,
        h,
        clusterIdx: bestC,
        seed: rng(),
        isHeroTower: false,
        hasAntenna: h > 1.35 && rng() < 0.22,
        antennaH: 0.22 + rng() * 0.32,
        stepTier: h > 1.1 && rng() < 0.32 ? 1 : 0,
      });
    }
  }

  return { clusters, buildings };
}

/**
 * Generates the dithered monochrome point-cloud buffer spanning every building facade,
 * corner edge, stepped roof, antenna spire, and canyon street stipple.
 */
export function buildCityPointsGeometry(layout: CityLayout): THREE.BufferGeometry {
  const rng = createRng(0xd17e4c);
  const positions = new Float32Array(MAX_CITY_POINTS * 3); // x: localX, y: normY (0..1), z: localZ
  const bInfo = new Float32Array(MAX_CITY_POINTS * 4);     // x: baseX, y: baseZ, z: clusterIdx, w: towerSeed
  const pStyle = new Float32Array(MAX_CITY_POINTS * 4);    // x: kind (0 win, 1 edge, 2 roof, 3 street, 4 ant), y: height, z: phase, w: size

  // Allocate point budget proportional to surface area (weighted heavily toward hero monoliths).
  const weights = layout.buildings.map((b) => {
    const area = (b.w + b.d) * 2 * b.h + b.w * b.d * 1.6;
    return area * (b.isHeroTower ? 2.3 : 1.0);
  });
  let totalWeight = 0;
  for (let i = 0; i < weights.length; i++) totalWeight += weights[i];

  const streetBudget = Math.floor(MAX_CITY_POINTS * 0.08);
  const buildingBudget = MAX_CITY_POINTS - streetBudget;

  let ptr = 0;
  const writePoint = (
    lx: number,
    ny: number,
    lz: number,
    b: BuildingDef,
    kind: number,
    size: number,
    phase: number,
  ) => {
    if (ptr >= MAX_CITY_POINTS) return;
    const p3 = ptr * 3;
    const p4 = ptr * 4;
    positions[p3] = lx;
    positions[p3 + 1] = ny;
    positions[p3 + 2] = lz;
    bInfo[p4] = b.x;
    bInfo[p4 + 1] = b.z;
    bInfo[p4 + 2] = b.clusterIdx;
    bInfo[p4 + 3] = b.seed;
    pStyle[p4] = kind;
    pStyle[p4 + 1] = b.h;
    pStyle[p4 + 2] = phase;
    pStyle[p4 + 3] = size;
    ptr++;
  };

  for (let bi = 0; bi < layout.buildings.length; bi++) {
    const b = layout.buildings[bi];
    const share = Math.max(120, Math.round((weights[bi] / totalWeight) * buildingBudget));
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    const winCols = Math.max(4, Math.round(b.w * 20));
    const winRows = Math.max(6, Math.round(b.h * 16));

    for (let k = 0; k < share && ptr < buildingBudget; k++) {
      const r = rng();
      const phase = rng();
      if (b.hasAntenna && r > 0.978) {
        // Vertical rooftop mast / beacon dots.
        const ny = 1.0 + (rng() * b.antennaH) / Math.max(b.h, 0.2);
        writePoint((rng() - 0.5) * 0.014, ny, (rng() - 0.5) * 0.014, b, 4.0, 1.35 + rng() * 0.7, phase);
      } else if (r < 0.24) {
        // Razor-crisp corner edges & vertical structural ribs for architectural silhouette.
        const corner = Math.floor(rng() * 4);
        const sx = corner === 0 || corner === 3 ? -hw : hw;
        const sz = corner < 2 ? -hd : hd;
        const jitter = (rng() - 0.5) * 0.012;
        const ny = rng();
        writePoint(sx + jitter, ny, sz - jitter, b, 1.0, 1.0 + rng() * 0.55, phase);
      } else if (r < 0.42) {
        // Rooftop rim + dithered penthouse stipple.
        const isRim = rng() < 0.62;
        if (isRim) {
          const edge = Math.floor(rng() * 4);
          const u = (rng() - 0.5) * 2;
          const lx = edge < 2 ? u * hw : edge === 2 ? -hw : hw;
          const lz = edge < 2 ? (edge === 0 ? -hd : hd) : u * hd;
          writePoint(lx, 1.0, lz, b, 2.0, 1.15 + rng() * 0.55, phase);
        } else {
          // Concentric stepped terrace grid on roof surface.
          const lx = (Math.floor(rng() * 7) / 6 - 0.5) * b.w * 0.86;
          const lz = (Math.floor(rng() * 7) / 6 - 0.5) * b.d * 0.86;
          writePoint(lx, 1.004, lz, b, 2.0, 0.9 + rng() * 0.4, phase);
        }
      } else {
        // Quantized dithered facade window matrix (Bayer/stipple feel matching data_city.png).
        const face = Math.floor(rng() * 4);
        const col = Math.floor(rng() * winCols);
        const row = Math.floor(rng() * winRows);
        // Subtle horizontal floor band gaps create authentic skyscraper mullions.
        const u = ((col + 0.5) / winCols - 0.5) * 0.94;
        const v = (row + 0.5) / winRows;
        const jitU = (rng() - 0.5) * 0.025;
        const jitV = (rng() - 0.5) * 0.012;
        let lx = 0;
        let lz = 0;
        if (face === 0) {
          lx = u * b.w + jitU;
          lz = hd;
        } else if (face === 1) {
          lx = u * b.w + jitU;
          lz = -hd;
        } else if (face === 2) {
          lx = hw;
          lz = u * b.d + jitU;
        } else {
          lx = -hw;
          lz = u * b.d + jitU;
        }
        // Pack quantized row hash into phase so whole floors flicker together slightly.
        const floorPhase = (((row * 7 + bi * 13) % 97) / 97) * 0.6 + phase * 0.4;
        writePoint(lx, Math.max(0.01, Math.min(0.995, v + jitV)), lz, b, 0.0, 0.85 + rng() * 0.65, floorPhase);
      }
    }
  }

  // Fill remaining budget with crisp street canyon dither stipple & low contour grid dots.
  const dummyStreet: BuildingDef = {
    x: 0,
    z: 0,
    w: 1,
    d: 1,
    h: 1,
    clusterIdx: 0,
    seed: 0.5,
    isHeroTower: false,
    hasAntenna: false,
    antennaH: 0,
    stepTier: 0,
  };
  while (ptr < MAX_CITY_POINTS) {
    const useCanyon = rng() < 0.42;
    let sx: number;
    let sz: number;
    if (useCanyon) {
      sx = (rng() < 0.5 ? 0.62 : -0.88) + (rng() - 0.5) * 0.34;
      sz = (rng() - 0.5) * 8.6 + 0.3;
    } else {
      // Quantized street dot matrix.
      sx = (Math.floor(rng() * 88) / 87 - 0.5) * 11.4;
      sz = (Math.floor(rng() * 68) / 67 - 0.5) * 8.8 + 0.3;
    }
    let bestC = 0;
    let bestD2 = Infinity;
    for (let c = 0; c < MAX_CLUSTERS; c++) {
      const dx = sx - layout.clusters[c].cx;
      const dz = sz - layout.clusters[c].cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestC = c;
      }
    }
    dummyStreet.x = sx;
    dummyStreet.z = sz;
    dummyStreet.clusterIdx = bestC;
    dummyStreet.seed = rng();
    writePoint(0, 0.002, 0, dummyStreet, 3.0, 0.72 + rng() * 0.45, rng());
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("aBuilding", new THREE.BufferAttribute(bInfo, 4));
  geo.setAttribute("aStyle", new THREE.BufferAttribute(pStyle, 4));
  geo.setDrawRange(0, MAX_CITY_POINTS);
  return geo;
}

/**
 * Generates ultra-fine 1px wireframe skyscraper corner edges, roof outlines,
 * selected floor plates, antenna masts, and canyon street vectors.
 */
export function buildCityWireGeometry(layout: CityLayout): THREE.BufferGeometry {
  const maxVerts = MAX_WIRE_SEGMENTS * 2;
  const positions = new Float32Array(maxVerts * 3);
  const meta = new Float32Array(maxVerts * 4); // x: baseX, y: baseZ, z: clusterIdx, w: height
  const kind = new Float32Array(maxVerts);     // 0: building edge, 1: street grid, 2: antenna

  let vPtr = 0;
  const pushSeg = (
    x0: number, ny0: number, z0: number,
    x1: number, ny1: number, z1: number,
    bx: number, bz: number, cIdx: number, bh: number, k: number,
  ) => {
    if (vPtr + 2 > maxVerts) return;
    let i3 = vPtr * 3;
    let i4 = vPtr * 4;
    positions[i3] = x0;
    positions[i3 + 1] = ny0;
    positions[i3 + 2] = z0;
    meta[i4] = bx;
    meta[i4 + 1] = bz;
    meta[i4 + 2] = cIdx;
    meta[i4 + 3] = bh;
    kind[vPtr] = k;
    vPtr++;

    i3 = vPtr * 3;
    i4 = vPtr * 4;
    positions[i3] = x1;
    positions[i3 + 1] = ny1;
    positions[i3 + 2] = z1;
    meta[i4] = bx;
    meta[i4 + 1] = bz;
    meta[i4 + 2] = cIdx;
    meta[i4 + 3] = bh;
    kind[vPtr] = k;
    vPtr++;
  };

  for (let i = 0; i < layout.buildings.length; i++) {
    const b = layout.buildings[i];
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    // 4 vertical corner struts
    pushSeg(-hw, 0, -hd, -hw, 1, -hd, b.x, b.z, b.clusterIdx, b.h, 0);
    pushSeg(hw, 0, -hd, hw, 1, -hd, b.x, b.z, b.clusterIdx, b.h, 0);
    pushSeg(hw, 0, hd, hw, 1, hd, b.x, b.z, b.clusterIdx, b.h, 0);
    pushSeg(-hw, 0, hd, -hw, 1, hd, b.x, b.z, b.clusterIdx, b.h, 0);
    // Roof frame
    pushSeg(-hw, 1, -hd, hw, 1, -hd, b.x, b.z, b.clusterIdx, b.h, 0);
    pushSeg(hw, 1, -hd, hw, 1, hd, b.x, b.z, b.clusterIdx, b.h, 0);
    pushSeg(hw, 1, hd, -hw, 1, hd, b.x, b.z, b.clusterIdx, b.h, 0);
    pushSeg(-hw, 1, hd, -hw, 1, -hd, b.x, b.z, b.clusterIdx, b.h, 0);

    // Extra mid floor bands on hero towers for crisp structural density.
    const bandCount = b.isHeroTower ? 3 : 1;
    for (let f = 1; f <= bandCount; f++) {
      const fy = f / (bandCount + 1);
      pushSeg(-hw, fy, hd, hw, fy, hd, b.x, b.z, b.clusterIdx, b.h, 0);
      pushSeg(-hw, fy, -hd, hw, fy, -hd, b.x, b.z, b.clusterIdx, b.h, 0);
      pushSeg(hw, fy, -hd, hw, fy, hd, b.x, b.z, b.clusterIdx, b.h, 0);
      pushSeg(-hw, fy, -hd, -hw, fy, hd, b.x, b.z, b.clusterIdx, b.h, 0);
    }

    if (b.hasAntenna) {
      const nyTop = 1.0 + b.antennaH / Math.max(b.h, 0.2);
      pushSeg(0, 1.0, 0, 0, nyTop, 0, b.x, b.z, b.clusterIdx, b.h, 2);
      // Crossbar near tip.
      pushSeg(-0.07, nyTop - 0.08, 0, 0.07, nyTop - 0.08, 0, b.x, b.z, b.clusterIdx, b.h, 2);
    }
  }

  // Ground lidar street avenues cutting between districts.
  for (let gx = -5.6; gx <= 5.61; gx += 0.8) {
    pushSeg(0, 0, -4.4, 0, 0, 4.8, gx, 0, 0, 1, 1);
  }
  for (let gz = -4.0; gz <= 4.81; gz += 0.8) {
    pushSeg(-5.8, 0, 0, 5.8, 0, 0, 0, gz, 0, 1, 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions.subarray(0, vPtr * 3), 3));
  geo.setAttribute("aWireMeta", new THREE.BufferAttribute(meta.subarray(0, vPtr * 4), 4));
  geo.setAttribute("aWireKind", new THREE.BufferAttribute(kind.subarray(0, vPtr), 1));
  return geo;
}

/**
 * 3-plane parallax atmospheric dust: far monochrome horizon cloud, mid data drift,
 * near crisp specks crossing right past the camera lens.
 */
export function buildCityDustGeometry(): THREE.BufferGeometry {
  const rng = createRng(0x3a9d55);
  const positions = new Float32Array(MAX_DUST_POINTS * 3);
  const meta = new Float32Array(MAX_DUST_POINTS * 4); // x: size, y: plane (0 far, 1 mid, 2 near), z: speed, w: seed

  for (let i = 0; i < MAX_DUST_POINTS; i++) {
    const pick = rng();
    const plane = pick < 0.34 ? 0 : pick < 0.84 ? 1 : 2;
    const p3 = i * 3;
    const p4 = i * 4;
    if (plane === 0) {
      positions[p3] = (rng() - 0.5) * 20.0;
      positions[p3 + 1] = 0.8 + rng() * 7.5;
      positions[p3 + 2] = -3.5 - rng() * 9.0;
      meta[p4] = 0.7 + rng() * 0.9;
      meta[p4 + 2] = 0.08 + rng() * 0.14;
    } else if (plane === 1) {
      positions[p3] = (rng() - 0.5) * 11.0;
      positions[p3 + 1] = 0.2 + rng() * 5.2;
      positions[p3 + 2] = (rng() - 0.5) * 8.0;
      meta[p4] = 0.85 + rng() * 1.1;
      meta[p4 + 2] = 0.32 + rng() * 0.65;
    } else {
      // Near foreground dust crossing right past the lens for parallax punch.
      positions[p3] = (rng() - 0.5) * 8.5;
      positions[p3 + 1] = 0.2 + rng() * 3.8;
      positions[p3 + 2] = 2.6 + rng() * 3.2;
      meta[p4] = 1.4 + rng() * 1.8;
      meta[p4 + 2] = 0.45 + rng() * 0.75;
    }
    meta[p4 + 1] = plane;
    meta[p4 + 3] = rng();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("aDust", new THREE.BufferAttribute(meta, 4));
  geo.setDrawRange(0, MAX_DUST_POINTS);
  return geo;
}

/**
 * Builds an instanced dark obsidian inner-core occlusion mesh (1 draw call) slightly inset
 * inside every building footprint so front skyscrapers crisply occlude background points,
 * eliminating additive white fog and matching data_city.png's sharp architectural silhouettes.
 */
export function buildCityCoresGeometry(layout: CityLayout): {
  geometry: THREE.BoxGeometry;
  matrices: Float32Array;
  count: number;
} {
  const count = layout.buildings.length;
  // Base unit box extending from y=0..1 so vertex shader scales cleanly by cluster height.
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.translate(0, 0.5, 0);

  const meta = new Float32Array(count * 4); // x: baseX, y: baseZ, z: clusterIdx, w: baseH
  const matrices = new Float32Array(count * 16);
  const dummy = new THREE.Object3D();

  for (let i = 0; i < count; i++) {
    const b = layout.buildings[i];
    const inset = 0.058;
    dummy.position.set(b.x, 0, b.z);
    dummy.scale.set(Math.max(0.06, b.w - inset), 1, Math.max(0.06, b.d - inset));
    dummy.updateMatrix();
    dummy.matrix.toArray(matrices, i * 16);
    meta[i * 4] = b.x;
    meta[i * 4 + 1] = b.z;
    meta[i * 4 + 2] = b.clusterIdx;
    meta[i * 4 + 3] = b.h;
  }

  geometry.setAttribute("aCoreMeta", new THREE.InstancedBufferAttribute(meta, 4));
  return { geometry, matrices, count };
}

/**
 * Dynamic link-arc line buffer for inter-session messages & data jumps between towers.
 */
export function buildPulseArcGeometry(): {
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  colors: Float32Array;
} {
  const maxVerts = MAX_PULSE_LINKS * PULSE_SEGS * 2;
  const positions = new Float32Array(maxVerts * 3);
  const colors = new Float32Array(maxVerts * 4);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 4));
  geometry.setDrawRange(0, 0);
  return { geometry, positions, colors };
}
