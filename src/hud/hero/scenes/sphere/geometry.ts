/**
 * Geometry, procedural monospace glyph atlas, and layout builders for the COST SPHERE hero scene.
 * Pure three.js + OffscreenCanvas (no DOM; Worker-safe).
 */
import * as THREE from "three";

export const SPHERE_RADIUS = 2.92;
export const SPHERE_CENTER_X = -2.28;
export const SPHERE_CENTER_Y = 0.0;
export const SPHERE_CENTER_Z = 0.0;

export const MAX_GLYPH_COLS = 176;
export const GLYPHS_PER_COL = 88;
export const MAX_GLYPH_CELLS = MAX_GLYPH_COLS * GLYPHS_PER_COL; // 15,488 crisp compact instanced glyphs (1 draw call)

export const MAX_RAYS = 2_400;
export const MAX_ARC_RIBBONS = 16;
export const RIBBON_SEGS = 40;
export const MAX_INTERIOR_FILAMENTS = 150;
export const FILAMENT_SEGS = 28;
export const MAX_DUST_POINTS = 4_200;
export const MAX_ANCHORS = 5;
export const HISTORY_TEX_W = 64;

export const SPHERE_TIER_SCALE: readonly number[] = [0.20, 0.40, 0.68, 1.0];

export const ATLAS_COLS = 16;
export const ATLAS_ROWS = 4; // 64 glyph slots
export const ATLAS_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ.$%/:+-·|_#@[]<>()=*!▓▒░█   ";

export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHAR_TO_INDEX = new Map<string, number>();
for (let i = 0; i < ATLAS_CHARS.length; i++) {
  const ch = ATLAS_CHARS[i];
  if (!CHAR_TO_INDEX.has(ch)) CHAR_TO_INDEX.set(ch, i);
}

export function charToGlyphIndex(ch: string): number {
  const upper = ch.toUpperCase();
  const idx = CHAR_TO_INDEX.get(upper);
  if (idx !== undefined) return idx;
  return 63; // blank space
}

/**
 * Generates a razor-sharp 1024×256 JetBrains Mono glyph atlas via OffscreenCanvas.
 * Used by a single InstancedMesh for thousands of scrolling sphere-surface text cells.
 */
export function buildGlyphAtlasTexture(): THREE.CanvasTexture {
  const cellW = 64;
  const cellH = 64;
  const canvas = new OffscreenCanvas(ATLAS_COLS * cellW, ATLAS_ROWS * cellH);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = '700 44px "JetBrains Mono", ui-monospace, monospace';

    for (let i = 0; i < ATLAS_CHARS.length && i < ATLAS_COLS * ATLAS_ROWS; i++) {
      const col = i % ATLAS_COLS;
      const row = Math.floor(i / ATLAS_COLS);
      const cx = col * cellW + cellW * 0.5;
      const cy = row * cellH + cellH * 0.5 + 2;
      const ch = ATLAS_CHARS[i];
      if (ch === "█") {
        ctx.fillRect(col * cellW + 10, row * cellH + 10, cellW - 20, cellH - 20);
      } else if (ch === "▓") {
        for (let py = 10; py < cellH - 10; py += 6) {
          for (let px = 10; px < cellW - 10; px += 6) {
            if (((px + py) / 6) % 2 === 0) {
              ctx.fillRect(col * cellW + px, row * cellH + py, 4, 4);
            }
          }
        }
      } else if (ch === "▒") {
        for (let py = 12; py < cellH - 12; py += 8) {
          for (let px = 12; px < cellW - 12; px += 8) {
            ctx.fillRect(col * cellW + px, row * cellH + py, 4, 4);
          }
        }
      } else if (ch === "░") {
        for (let py = 14; py < cellH - 14; py += 12) {
          for (let px = 14; px < cellW - 14; px += 12) {
            ctx.fillRect(col * cellW + px, row * cellH + py, 4, 4);
          }
        }
      } else if (ch !== " ") {
        ctx.fillText(ch, cx, cy);
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Builds instanced glyph cells distributed around the dramatic visible crescent band
 * of the huge half-sphere (columns running longitudinally top-to-bottom like cost_sphere.png).
 */
export function buildGlyphShellMesh(material: THREE.Material): {
  geometry: THREE.BufferGeometry;
  glyphAttr: THREE.InstancedBufferAttribute;
  mesh: THREE.InstancedMesh;
} {
  // Use a single small compact quad shared by every glyph instance.
  const baseGeo = new THREE.PlaneGeometry(0.068, 0.088, 1, 1);
  const matrices = new Float32Array(MAX_GLYPH_CELLS * 16);
  const cellMeta = new Float32Array(MAX_GLYPH_CELLS * 4);  // x: colNorm, y: rowNorm, z: bandSeed, w: brightness
  const glyphIdx = new Float32Array(MAX_GLYPH_CELLS);

  const rng = createRng(0xc0575f);
  const dummyObj = new THREE.Object3D();
  const normal = new THREE.Vector3();

  // Fill visible curved hemisphere shell band facing right/front toward camera.
  // Longitude theta sweeps from back-left (-0.28) to sharp right limb (+0.52) so the sphere looks hollow & huge!
  let ptr = 0;
  for (let col = 0; col < MAX_GLYPH_COLS; col++) {
    const colFrac = col / (MAX_GLYPH_COLS - 1);
    // Concentrate glyph columns tightly in the bright crescent band along the right outer rim.
    const bandZone = colFrac < 0.78 ? colFrac / 0.78 : (colFrac - 0.78) / 0.22;
    const isOuterBelt = colFrac < 0.78;
    const theta = isOuterBelt
      ? 0.06 + bandZone * 1.24 // razor-dense outer rim belt matching cost_sphere.png
      : -1.18 + bandZone * 1.15; // sparse moody concave interior columns
    const bandSeed = rng();
    // Sharp vertical text-column groupings with dark breathing gaps.
    const colActive = isOuterBelt ? (rng() < 0.74 ? 1.0 : 0.14) : (rng() < 0.34 ? 0.42 : 0.04);
    const colScrollSpeed = (rng() < 0.5 ? 1 : -1) * (0.04 + rng() * 0.14);
    void colScrollSpeed;

    for (let row = 0; row < GLYPHS_PER_COL; row++) {
      const rowFrac = row / (GLYPHS_PER_COL - 1);
      // Latitude phi from bottom pole (-1.34 rad) to top pole (+1.34 rad).
      const phi = (rowFrac - 0.5) * 2.66;
      const cosPhi = Math.cos(phi);
      const r = SPHERE_RADIUS + (isOuterBelt ? 0.0 : -0.14);

      const x = SPHERE_CENTER_X + r * cosPhi * Math.sin(theta);
      const y = SPHERE_CENTER_Y + r * Math.sin(phi);
      const z = SPHERE_CENTER_Z + r * cosPhi * Math.cos(theta);

      // Slight vertical clustering breaks columns into authentic data words/numbers.
      const wordGap = Math.sin(row * 0.52 + bandSeed * 18.0) > -0.45 ? 1.0 : 0.18;
      const densityBri = colActive * wordGap * (0.55 + rng() * 0.55);

      normal.set(x - SPHERE_CENTER_X, y - SPHERE_CENTER_Y, z - SPHERE_CENTER_Z).normalize();
      dummyObj.position.set(x, y, z);
      dummyObj.lookAt(x + normal.x, y + normal.y, z + normal.z);
      const sc = isOuterBelt ? 0.86 + Math.abs(Math.sin(theta)) * 0.26 : 0.72;
      dummyObj.scale.set(sc, sc, 1);
      dummyObj.updateMatrix();
      dummyObj.matrix.toArray(matrices, ptr * 16);

      cellMeta[ptr * 4] = colFrac;
      cellMeta[ptr * 4 + 1] = rowFrac;
      cellMeta[ptr * 4 + 2] = bandSeed;
      cellMeta[ptr * 4 + 3] = densityBri;

      // Initial alphanumeric / block glyph mix.
      const rGlyph = rng();
      if (rGlyph < 0.14) glyphIdx[ptr] = 56 + Math.floor(rng() * 4); // ▓▒░█
      else if (rGlyph < 0.62) glyphIdx[ptr] = Math.floor(rng() * 10); // 0-9
      else glyphIdx[ptr] = 10 + Math.floor(rng() * 26); // A-Z
      ptr++;
    }
  }

  const glyphAttr = new THREE.InstancedBufferAttribute(glyphIdx, 1);
  baseGeo.setAttribute("aCellMeta", new THREE.InstancedBufferAttribute(cellMeta, 4));
  baseGeo.setAttribute("aGlyphIdx", glyphAttr);

  const mesh = new THREE.InstancedMesh(baseGeo, material, MAX_GLYPH_CELLS);
  mesh.instanceMatrix.array.set(matrices);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;

  return {
    geometry: baseGeo,
    glyphAttr,
    mesh,
  };
}

/**
 * Twin outer concentric meridian rims + precision radial degree ticks framing the right limb.
 */
export function buildSphereRimGeometry(): THREE.BufferGeometry {
  const segs = 128;
  const pts: number[] = [];
  const meta: number[] = []; // x: kind (0 bright rim, 1 outer bezel, 2 tick), y: angle01

  const addArc = (radius: number, theta: number, kind: number) => {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs - 0.5) * Math.PI * 0.96;
      const a1 = ((i + 1) / segs - 0.5) * Math.PI * 0.96;
      const x0 = SPHERE_CENTER_X + radius * Math.cos(a0) * Math.sin(theta);
      const y0 = SPHERE_CENTER_Y + radius * Math.sin(a0);
      const z0 = SPHERE_CENTER_Z + radius * Math.cos(a0) * Math.cos(theta);
      const x1 = SPHERE_CENTER_X + radius * Math.cos(a1) * Math.sin(theta);
      const y1 = SPHERE_CENTER_Y + radius * Math.sin(a1);
      const z1 = SPHERE_CENTER_Z + radius * Math.cos(a1) * Math.cos(theta);
      pts.push(x0, y0, z0, x1, y1, z1);
      meta.push(kind, i / segs, kind, (i + 1) / segs);
    }
  };

  // Sharp double-bezel limb curving right down the center-right of the frame.
  addArc(SPHERE_RADIUS + 0.03, 1.38, 0.0);
  addArc(SPHERE_RADIUS + 0.14, 1.38, 1.0);
  addArc(SPHERE_RADIUS + 0.03, 1.24, 1.0);
  // Subtle inner rim framing the hollow cavity.
  addArc(SPHERE_RADIUS - 0.06, -0.34, 1.0);

  // Precision radial ticks projecting off the outer curved bezel.
  const tickCount = 84;
  for (let i = 0; i < tickCount; i++) {
    const u = i / (tickCount - 1);
    const phi = (u - 0.5) * Math.PI * 0.92;
    const isMajor = i % 6 === 0;
    const r0 = SPHERE_RADIUS + 0.15;
    const r1 = r0 + (isMajor ? 0.16 : 0.07);
    const sinT = Math.sin(1.38);
    const cosT = Math.cos(1.38);
    const x0 = SPHERE_CENTER_X + r0 * Math.cos(phi) * sinT;
    const y0 = SPHERE_CENTER_Y + r0 * Math.sin(phi);
    const z0 = SPHERE_CENTER_Z + r0 * Math.cos(phi) * cosT;
    const x1 = SPHERE_CENTER_X + r1 * Math.cos(phi) * sinT;
    const y1 = SPHERE_CENTER_Y + r1 * Math.sin(phi);
    const z1 = SPHERE_CENTER_Z + r1 * Math.cos(phi) * cosT;
    pts.push(x0, y0, z0, x1, y1, z1);
    meta.push(isMajor ? 0.0 : 2.0, u, isMajor ? 0.0 : 2.0, u);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  geo.setAttribute("aRimMeta", new THREE.Float32BufferAttribute(meta, 2));
  return geo;
}

/**
 * Exploding radial cost/token light strands bursting straight outward from the right curved limb.
 */
export function buildRadialRaysGeometry(): THREE.BufferGeometry {
  const rng = createRng(0x8a457d);
  const vertCount = MAX_RAYS * 2;
  const positions = new Float32Array(vertCount * 3); // x: phi, y: bucket01, z: seed
  const rayMeta = new Float32Array(vertCount * 4);   // x: endFlag (0 base, 1 tip), y: lenBase, z: speed, w: colorKind (0 white, 1 green, 2 red)

  for (let i = 0; i < MAX_RAYS; i++) {
    const phi = (rng() - 0.5) * 2.52;
    const bucket01 = (phi + 1.26) / 2.52;
    const seed = rng();
    // Sharp spiky cluster envelope with clear dark black gaps between radial bursts!
    const clusterEnvelope =
      Math.exp(-Math.pow((phi - 0.22) * 3.8, 2)) * 1.85 +
      Math.exp(-Math.pow((phi + 0.52) * 4.2, 2)) * 1.55 +
      Math.exp(-Math.pow((phi - 0.78) * 5.0, 2)) * 1.25 +
      Math.exp(-Math.pow((phi + 0.08) * 6.5, 2)) * 0.95;
    const isSpike = rng() < 0.32 + clusterEnvelope * 0.22;
    const lenBase = isSpike
      ? 0.45 + Math.pow(rng(), 1.65) * (0.95 + clusterEnvelope * 1.25)
      : 0.14 + rng() * 0.42;
    const speed = 0.55 + rng() * 1.85;
    const cPick = rng();
    const colorKind = cPick < 0.42 ? 0 : cPick < 0.82 ? 1 : 2;

    const i0 = i * 2;
    positions[i0 * 3] = phi;
    positions[i0 * 3 + 1] = bucket01;
    positions[i0 * 3 + 2] = seed;
    rayMeta[i0 * 4] = 0;
    rayMeta[i0 * 4 + 1] = lenBase;
    rayMeta[i0 * 4 + 2] = speed;
    rayMeta[i0 * 4 + 3] = colorKind;

    const i1 = i0 + 1;
    positions[i1 * 3] = phi;
    positions[i1 * 3 + 1] = bucket01;
    positions[i1 * 3 + 2] = seed;
    rayMeta[i1 * 4] = 1;
    rayMeta[i1 * 4 + 1] = lenBase;
    rayMeta[i1 * 4 + 2] = speed;
    rayMeta[i1 * 4 + 3] = colorKind;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("aRayMeta", new THREE.BufferAttribute(rayMeta, 4));
  geo.setDrawRange(0, vertCount);
  return geo;
}

/**
 * Dramatic curved tapered orbital arc ribbons swooping through the dark interior concavity
 * of the half-sphere (white/silver, emerald green, and bright crimson red for blocked sessions!).
 */
export function buildArcRibbonsGeometry(): THREE.BufferGeometry {
  const rng = createRng(0x4bc21b);
  const vertsPerRibbon = (RIBBON_SEGS + 1) * 2;
  const trisPerRibbon = RIBBON_SEGS * 2;
  const totalVerts = MAX_ARC_RIBBONS * vertsPerRibbon;
  const totalIdx = MAX_ARC_RIBBONS * trisPerRibbon * 3;

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const arcMeta = new Float32Array(totalVerts * 4); // x: ribbonIdx, y: colorKind (0 white, 1 green, 2 red), z: speed, w: seed
  const indices = new Uint32Array(totalIdx);

  let vBase = 0;
  let iPtr = 0;

  for (let r = 0; r < MAX_ARC_RIBBONS; r++) {
    // Spread sweeping arcs dramatically across the upper, middle, and lower concave interior.
    const latOffset = ((r / (MAX_ARC_RIBBONS - 1)) - 0.5) * 3.85 + (rng() - 0.5) * 0.25;
    const isHero = r === 1 || r === 3 || r === 5 || r === 7 || r === 9 || r === 11 || r === 13;
    const radius = SPHERE_RADIUS * (isHero ? 0.72 + rng() * 0.20 : 0.54 + rng() * 0.34);
    const tiltX = (rng() - 0.5) * 0.48;
    const tiltZ = (rng() - 0.5) * 0.34;
    const span = isHero ? 1.65 + rng() * 0.55 : 1.05 + rng() * 0.85;
    const startAng = -1.62 + (rng() - 0.5) * 0.42;
    const halfWidth = isHero ? 0.088 + rng() * 0.068 : 0.032 + rng() * 0.038;
    // Bold crimson red arcs (3, 7, 11), emerald green active arcs, and crisp white silver arcs!
    const colorKind = r === 3 || r === 7 || r === 11 ? 2 : r % 3 === 0 ? 0 : 1;
    const speed = (rng() < 0.5 ? 1 : -1) * (0.28 + rng() * 0.45);
    const seed = rng();

    const rotEuler = new THREE.Euler(tiltX, 0, tiltZ);
    const pCenter = new THREE.Vector3();
    const pNext = new THREE.Vector3();
    const tangent = new THREE.Vector3();
    const side = new THREE.Vector3();
    const upRef = new THREE.Vector3(0, 1, 0);

    for (let s = 0; s <= RIBBON_SEGS; s++) {
      const u = s / RIBBON_SEGS;
      const ang = startAng + u * span;
      const taper = Math.sin(u * Math.PI); // razor-needle tips, thick glowing center crescent!
      const w = halfWidth * Math.pow(taper, 0.78);

      pCenter.set(Math.sin(ang) * radius * 0.92, latOffset * 0.42 + Math.sin(u * Math.PI) * 0.36, Math.cos(ang) * radius * 0.72);
      pCenter.applyEuler(rotEuler);
      pCenter.x += SPHERE_CENTER_X + 0.72;
      pCenter.y += SPHERE_CENTER_Y;
      pCenter.z += SPHERE_CENTER_Z + 0.32;

      const angNext = ang + 0.04;
      pNext.set(Math.sin(angNext) * radius * 0.92, latOffset * 0.42 + Math.sin(Math.min(1, u + 0.02) * Math.PI) * 0.36, Math.cos(angNext) * radius * 0.72);
      pNext.applyEuler(rotEuler);
      pNext.x += SPHERE_CENTER_X + 0.72;
      pNext.y += SPHERE_CENTER_Y;
      pNext.z += SPHERE_CENTER_Z + 0.32;

      tangent.copy(pNext).sub(pCenter).normalize();
      side.crossVectors(tangent, upRef).normalize();
      if (side.lengthSq() < 0.01) side.set(0, 1, 0);
      // Tilt ribbon width slightly vertically so camera reads bold glowing crescents.
      side.y += 0.65;
      side.normalize();

      for (let edge = 0; edge < 2; edge++) {
        const sign = edge === 0 ? -1 : 1;
        const vIdx = vBase + s * 2 + edge;
        positions[vIdx * 3] = pCenter.x + side.x * sign * w;
        positions[vIdx * 3 + 1] = pCenter.y + side.y * sign * w;
        positions[vIdx * 3 + 2] = pCenter.z + side.z * sign * w;
        uvs[vIdx * 2] = u;
        uvs[vIdx * 2 + 1] = edge;
        arcMeta[vIdx * 4] = r;
        arcMeta[vIdx * 4 + 1] = colorKind;
        arcMeta[vIdx * 4 + 2] = speed;
        arcMeta[vIdx * 4 + 3] = seed;
      }

      if (s < RIBBON_SEGS) {
        const a = vBase + s * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices[iPtr++] = a;
        indices[iPtr++] = b;
        indices[iPtr++] = c;
        indices[iPtr++] = b;
        indices[iPtr++] = d;
        indices[iPtr++] = c;
      }
    }
    vBase += vertsPerRibbon;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute("aArcMeta", new THREE.BufferAttribute(arcMeta, 4));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

/**
 * Wispy emerald/silver vertical meridian filaments drifting inside the dark concave bowl.
 */
export function buildInteriorFilamentsGeometry(): THREE.BufferGeometry {
  const rng = createRng(0x1f11a4);
  const vertCount = MAX_INTERIOR_FILAMENTS * FILAMENT_SEGS * 2;
  const positions = new Float32Array(vertCount * 3);
  const meta = new Float32Array(vertCount * 3); // x: u (0..1), y: seed, z: colorMix

  let vPtr = 0;
  for (let i = 0; i < MAX_INTERIOR_FILAMENTS; i++) {
    const theta = -1.45 + rng() * 2.15;
    const rad = SPHERE_RADIUS * (0.68 + rng() * 0.28);
    const seed = rng();
    const colorMix = rng();
    const phiSpan = 1.9 + rng() * 0.9;
    const phiMid = (rng() - 0.5) * 0.4;

    for (let s = 0; s < FILAMENT_SEGS; s++) {
      const u0 = s / FILAMENT_SEGS;
      const u1 = (s + 1) / FILAMENT_SEGS;
      const p0 = phiMid + (u0 - 0.5) * phiSpan;
      const p1 = phiMid + (u1 - 0.5) * phiSpan;
      const wobble0 = Math.sin(u0 * 7.0 + seed * 15.0) * 0.06;
      const wobble1 = Math.sin(u1 * 7.0 + seed * 15.0) * 0.06;

      let p3 = vPtr * 3;
      positions[p3] = SPHERE_CENTER_X + rad * Math.cos(p0) * Math.sin(theta + wobble0);
      positions[p3 + 1] = SPHERE_CENTER_Y + rad * Math.sin(p0);
      positions[p3 + 2] = SPHERE_CENTER_Z + rad * Math.cos(p0) * Math.cos(theta + wobble0);
      meta[p3] = u0;
      meta[p3 + 1] = seed;
      meta[p3 + 2] = colorMix;
      vPtr++;

      p3 = vPtr * 3;
      positions[p3] = SPHERE_CENTER_X + rad * Math.cos(p1) * Math.sin(theta + wobble1);
      positions[p3 + 1] = SPHERE_CENTER_Y + rad * Math.sin(p1);
      positions[p3 + 2] = SPHERE_CENTER_Z + rad * Math.cos(p1) * Math.cos(theta + wobble1);
      meta[p3] = u1;
      meta[p3 + 1] = seed;
      meta[p3 + 2] = colorMix;
      vPtr++;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("aFilMeta", new THREE.BufferAttribute(meta, 3));
  return geo;
}

/**
 * Overlapping translucent wireframe background spheres (inspired by wire_spheres.png).
 * Packed into 1 draw call with per-sphere id & color tint (sage green, pale silver, muted crimson).
 */
export function buildBackgroundWireSpheresGeometry(): THREE.BufferGeometry {
  const specs: ReadonlyArray<{
    cx: number; cy: number; cz: number; r: number; rings: number; merids: number; color: [number, number, number]; opacity: number;
  }> = [
    { cx: 1.55, cy: 1.35, cz: -3.2, r: 2.05, rings: 12, merids: 16, color: [0.34, 0.72, 0.44], opacity: 0.20 }, // sage green rear-right
    { cx: 3.15, cy: -0.45, cz: -4.1, r: 1.35, rings: 10, merids: 14, color: [0.85, 0.88, 0.86], opacity: 0.16 }, // silver far-right
    { cx: 0.35, cy: -1.65, cz: -2.6, r: 1.55, rings: 10, merids: 14, color: [0.92, 0.24, 0.28], opacity: 0.22 }, // crimson lower overlap
    { cx: -0.85, cy: 2.25, cz: -4.6, r: 2.45, rings: 12, merids: 18, color: [0.36, 0.68, 0.48], opacity: 0.14 }, // huge top rear sphere
  ];

  const pts: number[] = [];
  const colors: number[] = [];
  const sphereIds: number[] = [];
  const segs = 40;

  specs.forEach((sp, sIdx) => {
    // Latitude rings
    for (let ri = 1; ri < sp.rings; ri++) {
      const phi = (ri / sp.rings - 0.5) * Math.PI;
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi);
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        pts.push(
          sp.cx + sp.r * cosP * Math.cos(a0), sp.cy + sp.r * sinP, sp.cz + sp.r * cosP * Math.sin(a0),
          sp.cx + sp.r * cosP * Math.cos(a1), sp.cy + sp.r * sinP, sp.cz + sp.r * cosP * Math.sin(a1),
        );
        for (let k = 0; k < 2; k++) {
          colors.push(sp.color[0], sp.color[1], sp.color[2], sp.opacity);
          sphereIds.push(sIdx);
        }
      }
    }
    // Longitude meridians
    for (let mi = 0; mi < sp.merids; mi++) {
      const theta = (mi / sp.merids) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        pts.push(
          sp.cx + sp.r * Math.cos(a0) * cosT, sp.cy + sp.r * Math.sin(a0), sp.cz + sp.r * Math.cos(a0) * sinT,
          sp.cx + sp.r * Math.cos(a1) * cosT, sp.cy + sp.r * Math.sin(a1), sp.cz + sp.r * Math.cos(a1) * sinT,
        );
        for (let k = 0; k < 2; k++) {
          colors.push(sp.color[0], sp.color[1], sp.color[2], sp.opacity * 0.85);
          sphereIds.push(sIdx);
        }
      }
    }
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  geo.setAttribute("aColor", new THREE.Float32BufferAttribute(colors, 4));
  geo.setAttribute("aSphereId", new THREE.Float32BufferAttribute(sphereIds, 1));
  return geo;
}

/**
 * 3-layer parallax ambient dust & sparks around the Cost Sphere.
 */
export function buildSphereDustGeometry(): THREE.BufferGeometry {
  const rng = createRng(0x521b9d);
  const positions = new Float32Array(MAX_DUST_POINTS * 3);
  const meta = new Float32Array(MAX_DUST_POINTS * 4); // x: size, y: plane, z: speed, w: seed

  for (let i = 0; i < MAX_DUST_POINTS; i++) {
    const pick = rng();
    const plane = pick < 0.35 ? 0 : pick < 0.84 ? 1 : 2;
    const p3 = i * 3;
    const p4 = i * 4;
    if (plane === 0) {
      positions[p3] = (rng() - 0.5) * 18.0;
      positions[p3 + 1] = (rng() - 0.5) * 11.0;
      positions[p3 + 2] = -3.0 - rng() * 8.0;
      meta[p4] = 0.65 + rng() * 0.85;
      meta[p4 + 2] = 0.08 + rng() * 0.14;
    } else if (plane === 1) {
      positions[p3] = -1.2 + (rng() - 0.5) * 9.5;
      positions[p3 + 1] = (rng() - 0.5) * 6.8;
      positions[p3 + 2] = (rng() - 0.5) * 5.0;
      meta[p4] = 0.85 + rng() * 1.1;
      meta[p4 + 2] = 0.25 + rng() * 0.55;
    } else {
      positions[p3] = (rng() - 0.5) * 8.5;
      positions[p3 + 1] = (rng() - 0.5) * 4.5;
      positions[p3 + 2] = 2.6 + rng() * 3.0;
      meta[p4] = 1.4 + rng() * 1.8;
      meta[p4 + 2] = 0.42 + rng() * 0.68;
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
