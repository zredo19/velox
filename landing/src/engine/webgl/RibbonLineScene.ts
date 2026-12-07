import * as THREE from "three";
import { clamp, easeQuadInOut } from "../dynamics";
import {
  ribbonFragmentShader,
  ribbonTipFragmentShader,
  ribbonTipVertexShader,
  ribbonVertexShader,
} from "./shaders/ribbon.glsl";

const CURVE_SAMPLES = 260;

// Exact HSV coordinates for #2A38EE -> #5A90FF
const HSV_START = new THREE.Vector3(0.6548, 0.8235, 0.9333);
const HSV_END = new THREE.Vector3(0.6121, 0.6471, 1.0);

/**
 * Flat 2D vector-sharp screen-space ribbon locked 1:1 to `#velox-reel`'s document scroll.
 * Extrudes left/right pairs in orthographic pixel coordinates along a CatmullRomCurve3,
 * shaded with pure flat HSV (#2A38EE -> #5A90FF) and crisp `fwidth` anti-aliasing.
 */
export class RibbonLineScene {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(0, 1440, 0, 900, -10, 10);

  private readonly group = new THREE.Group();
  private readonly stripMaterial: THREE.ShaderMaterial;
  private readonly tipMaterial: THREE.ShaderMaterial;
  private stripMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private readonly tipMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private sampledPoints: THREE.Vector3[] = [];
  private builtWidth = 0;
  private builtHeight = 0;
  private strokeWidthPx = 38;
  private cachedReelEl: HTMLElement | null = null;

  constructor() {
    this.camera.position.set(0, 0, 5);
    this.scene.add(this.group);

    this.stripMaterial = new THREE.ShaderMaterial({
      vertexShader: ribbonVertexShader,
      fragmentShader: ribbonFragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uShowRatio: { value: 0 },
        uOpacity: { value: 1 },
        uHsvStart: { value: HSV_START.clone() },
        uHsvEnd: { value: HSV_END.clone() },
      },
    });

    this.tipMaterial = new THREE.ShaderMaterial({
      vertexShader: ribbonTipVertexShader,
      fragmentShader: ribbonTipFragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTipRatio: { value: 0 },
        uOpacity: { value: 1 },
        uHsvStart: { value: HSV_START.clone() },
        uHsvEnd: { value: HSV_END.clone() },
      },
    });

    this.tipMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.tipMaterial);
    this.tipMesh.frustumCulled = false;
    this.tipMesh.renderOrder = 2;
    this.group.add(this.tipMesh);
  }

  private getReelElement(): HTMLElement | null {
    if (this.cachedReelEl && this.cachedReelEl.isConnected) {
      return this.cachedReelEl;
    }
    this.cachedReelEl = document.getElementById("velox-reel");
    return this.cachedReelEl;
  }

  private rebuildGeometry(vw: number, reelH: number): void {
    const safeW = Math.max(320, Math.round(vw));
    const safeH = Math.max(540, Math.round(reelH));
    if (
      this.stripMesh &&
      Math.abs(safeW - this.builtWidth) < 4 &&
      Math.abs(safeH - this.builtHeight) < 8
    ) {
      return;
    }

    this.builtWidth = safeW;
    this.builtHeight = safeH;
    // ~38px stroke width at 1440px desktop, fluidly scaled across viewports
    this.strokeWidthPx = clamp(safeW * (38 / 1440), 20, 46);
    const halfW = this.strokeWidthPx * 0.5;

    // Wide calligraphic Lusion-style path anchored inside `#velox-reel`:
    // Enters top-left behind "Zero Bloat, / Full Velocity", sweeps a grand open loop
    // framing the left/top of the showcase, crosses behind the morphing screen, and exits
    // cleanly off the right edge BEFORE `#velox-modules` ("Core Systems").
    const controlPts = [
      new THREE.Vector3(-0.06 * safeW, 0.05 * safeH, 0),
      new THREE.Vector3(0.24 * safeW, 0.11 * safeH, 0),
      new THREE.Vector3(0.47 * safeW, 0.24 * safeH, 0),
      new THREE.Vector3(0.22 * safeW, 0.41 * safeH, 0),
      new THREE.Vector3(0.05 * safeW, 0.29 * safeH, 0),
      new THREE.Vector3(0.22 * safeW, 0.15 * safeH, 0),
      new THREE.Vector3(0.66 * safeW, 0.30 * safeH, 0),
      new THREE.Vector3(0.89 * safeW, 0.54 * safeH, 0),
      new THREE.Vector3(0.74 * safeW, 0.78 * safeH, 0),
      new THREE.Vector3(1.08 * safeW, 0.88 * safeH, 0),
    ];

    const curve = new THREE.CatmullRomCurve3(controlPts, false, "catmullrom", 0.55);
    const pts = curve.getSpacedPoints(CURVE_SAMPLES);
    this.sampledPoints = pts;

    const count = pts.length;
    const positions = new Float32Array(count * 2 * 3);
    const lineRatios = new Float32Array(count * 2);
    const sides = new Float32Array(count * 2);
    const overlapAos = new Float32Array(count * 2);
    const indices = new Uint16Array((count - 1) * 6);

    // Compute subtle 0.90..1.00 overlap shadow on the lower pass where the upper loop crosses it
    const overlapDistSq = Math.pow(this.strokeWidthPx * 1.45, 2);

    for (let i = 0; i < count; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(count - 1, i + 1)];
      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;

      // 2D perpendicular normal
      const nx = -ty;
      const ny = tx;

      const p = pts[i];
      const ratio = i / (count - 1);

      // Check if a later portion of the stroke overlaps above this segment
      let ao = 1.0;
      for (let j = i + 30; j < count; j++) {
        const dx = pts[j].x - p.x;
        const dy = pts[j].y - p.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < overlapDistSq) {
          const proximity = 1 - Math.sqrt(dSq / overlapDistSq);
          ao = Math.min(ao, 1 - proximity * 0.1);
        }
      }

      const v0 = i * 2;
      const v1 = v0 + 1;

      positions[v0 * 3] = p.x - nx * halfW;
      positions[v0 * 3 + 1] = p.y - ny * halfW;
      positions[v0 * 3 + 2] = 0;

      positions[v1 * 3] = p.x + nx * halfW;
      positions[v1 * 3 + 1] = p.y + ny * halfW;
      positions[v1 * 3 + 2] = 0;

      lineRatios[v0] = ratio;
      lineRatios[v1] = ratio;

      sides[v0] = 0.0;
      sides[v1] = 1.0;

      overlapAos[v0] = ao;
      overlapAos[v1] = ao;

      if (i < count - 1) {
        const idx = i * 6;
        indices[idx] = v0;
        indices[idx + 1] = v1;
        indices[idx + 2] = v0 + 2;
        indices[idx + 3] = v1;
        indices[idx + 4] = v1 + 2;
        indices[idx + 5] = v0 + 2;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("aLineRatio", new THREE.BufferAttribute(lineRatios, 1));
    geometry.setAttribute("aSide", new THREE.BufferAttribute(sides, 1));
    geometry.setAttribute("aOverlapAo", new THREE.BufferAttribute(overlapAos, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    if (this.stripMesh) {
      this.stripMesh.geometry.dispose();
      this.stripMesh.geometry = geometry;
    } else {
      this.stripMesh = new THREE.Mesh(geometry, this.stripMaterial);
      this.stripMesh.frustumCulled = false;
      this.stripMesh.renderOrder = 1;
      this.group.add(this.stripMesh);
    }

    this.tipMesh.scale.set(this.strokeWidthPx, this.strokeWidthPx, 1);
  }

  private samplePolylineAt(ratio: number, out: THREE.Vector3): void {
    const pts = this.sampledPoints;
    if (pts.length === 0) {
      out.set(0, 0, 0);
      return;
    }
    const f = clamp(ratio, 0, 1) * (pts.length - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(pts.length - 1, i0 + 1);
    const t = f - i0;
    out.lerpVectors(pts[i0], pts[i1], t);
  }

  update(params: {
    viewportW: number;
    viewportH: number;
    scrollY: number;
    reelTopDoc: number;
    reelHeightDoc: number;
  }): boolean {
    const { viewportW, viewportH, scrollY, reelTopDoc, reelHeightDoc } = params;

    // 100% invisible at top of page (scrollY == 0)
    if (scrollY <= 1) {
      this.group.visible = false;
      return false;
    }

    // Measure live `#velox-reel` rect for exact 1:1 scroll lock to the paper
    let reelTopPx = reelTopDoc - scrollY;
    let reelH = reelHeightDoc;

    const reelEl = this.getReelElement();
    if (reelEl) {
      const rect = reelEl.getBoundingClientRect();
      reelTopPx = rect.top;
      reelH = rect.height;
    }

    if (reelH <= 40) {
      this.group.visible = false;
      return false;
    }

    // Cull cleanly once `#velox-reel` scrolls completely above or far below viewport
    const reelBottomPx = reelTopPx + reelH;
    if (reelBottomPx < -80 || reelTopPx > viewportH * 1.05) {
      this.group.visible = false;
      return false;
    }

    // Direct, lag-free scroll reveal locked to `#velox-reel` traversing the viewport
    const rawProgress = clamp((viewportH * 0.92 - reelTopPx) / Math.max(1, reelH * 0.86), 0, 1);
    const showRatio = easeQuadInOut(rawProgress);

    if (showRatio <= 0.002) {
      this.group.visible = false;
      return false;
    }

    // Keep orthographic screen-space camera matched 1:1 to CSS pixels
    if (this.camera.right !== viewportW || this.camera.bottom !== viewportH) {
      this.camera.left = 0;
      this.camera.right = viewportW;
      this.camera.top = 0;
      this.camera.bottom = viewportH;
      this.camera.updateProjectionMatrix();
    }

    this.rebuildGeometry(viewportW, reelH);

    // Lock group Y directly to `#velox-reel`'s exact viewport pixel top
    this.group.visible = true;
    this.group.position.set(0, reelTopPx, 0);

    this.stripMaterial.uniforms.uShowRatio.value = showRatio;
    this.stripMaterial.uniforms.uOpacity.value = 1;

    // Position the flat seamless round tip cap at the exact leading stroke endpoint
    this.samplePolylineAt(showRatio, this.tipMesh.position);
    this.tipMesh.position.z = 0.05;
    this.tipMaterial.uniforms.uTipRatio.value = showRatio;
    this.tipMaterial.uniforms.uOpacity.value = showRatio > 0.004 && showRatio < 0.998 ? 1 : 0;
    this.tipMesh.visible = showRatio > 0.004 && showRatio < 0.998;

    return true;
  }

  dispose(): void {
    this.stripMesh?.geometry.dispose();
    this.stripMaterial.dispose();
    this.tipMesh.geometry.dispose();
    this.tipMaterial.dispose();
  }
}
