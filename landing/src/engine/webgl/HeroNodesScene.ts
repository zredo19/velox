import * as THREE from "three";
import { clamp, damp, smoothstep } from "../dynamics";

interface CrossBody {
  mesh: THREE.Mesh;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  homeOffset: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  idleAxis: THREE.Vector3;
  idleSpeed: number;
  radius: number;
  mass: number;
  baseScale: number;
  phase: number;
}

const HERO_CAMERA_FOV = 28;
const HERO_CAMERA_Z = 10.6;
const HERO_CORNER_RADIUS_PX = 20.0;

const ACCENT_PALETTE: readonly { main: string; emissive: string }[] = [
  { main: "#1A2FFB", emissive: "#08127A" }, // Velox Electric Cobalt
  { main: "#E8754A", emissive: "#6A2812" }, // Claude Terracotta
  { main: "#10B981", emissive: "#074B34" }, // Codex Emerald
];

const HERO_COMPOSITE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HERO_COMPOSITE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uHeroTex;
  uniform vec2 uSizePx;
  uniform float uRadiusPx;
  uniform float uOpacity;
  uniform float uPulseGlow;
  uniform vec3 uAccentGlow;

  varying vec2 vUv;

  float roundedBoxSDF(vec2 p, vec2 halfSize, float radius) {
    vec2 q = abs(p) - halfSize + vec2(radius);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
  }

  void main() {
    vec2 halfSize = uSizePx * 0.5;
    vec2 pxCoord = (vUv - 0.5) * uSizePx;
    float radius = min(uRadiusPx, min(halfSize.x, halfSize.y));
    float sdf = roundedBoxSDF(pxCoord, halfSize, radius);
    float aa = max(0.75, fwidth(sdf));
    float mask = 1.0 - smoothstep(-aa, aa, sdf);

    if (mask <= 0.002 || uOpacity <= 0.002) discard;

    vec4 tex = texture2D(uHeroTex, vUv);

    // Subtle dark architectural vignette & pulse backlight inside the #111319 frame
    vec2 centered = (vUv - 0.5) * 2.0;
    float radial = dot(centered, centered);
    float vig = 1.0 - smoothstep(0.35, 1.55, radial) * 0.24;

    vec3 linearCol = tex.rgb * vig;
    linearCol += uAccentGlow * exp(-radial * 2.2) * uPulseGlow * 0.08;

    // Crisp hairline inner glass rim along the 20px rounded perimeter
    float border = smoothstep(-2.0, -0.5, sdf) * (1.0 - smoothstep(-0.2, 0.7, sdf));
    linearCol = mix(linearCol, vec3(0.06, 0.075, 0.11), border * 0.65);

    gl_FragColor = vec4(linearCol, mask * uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Merges an array of indexed/non-indexed BufferGeometries sharing position, normal, and color.
 */
function mergeSculptureGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const normalized = parts.map((src) => {
    const g = src.index ? src.toNonIndexed() : src.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.color) {
      const count = g.attributes.position.count;
      const white = new Float32Array(count * 3).fill(1);
      g.setAttribute("color", new THREE.BufferAttribute(white, 3));
    }
    totalVerts += g.attributes.position.count;
    return g;
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const g of normalized) {
    const pos = g.attributes.position as THREE.BufferAttribute;
    const norm = g.attributes.normal as THREE.BufferAttribute;
    const col = g.attributes.color as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    colors.set(col.array as Float32Array, offset * 3);
    offset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds ONE precision hollow 3-axis architectural cross (3 orthogonal smooth cylinders
 * with beveled recessed dark cavities at all 6 ends and a smoothly filleted central core).
 */
function createHollowCrossGeometry(): THREE.BufferGeometry {
  const outerR = 0.255;
  const halfLen = 0.72;
  const boreR = 0.142;
  const cavityDepth = 0.23;
  const lip = 0.036;

  // Profile points from bottom cavity floor -> outer barrel -> top cavity floor
  // Each entry: [radius, y, aoFactor]
  const profileSpec: readonly [number, number, number][] = [
    // Bottom recessed dark cavity
    [0.002, -halfLen + cavityDepth, 0.05],
    [boreR * 0.85, -halfLen + cavityDepth, 0.08],
    [boreR, -halfLen + cavityDepth - 0.018, 0.14],
    [boreR, -halfLen + lip * 1.4, 0.42],
    [boreR, -halfLen + lip * 0.55, 0.76],
    // Bottom rounded architectural lip bevel
    [boreR + (outerR - boreR) * 0.28, -halfLen + lip * 0.12, 0.94],
    [(boreR + outerR) * 0.55, -halfLen, 1.0],
    [outerR - lip * 0.42, -halfLen + lip * 0.16, 1.0],
    [outerR - lip * 0.08, -halfLen + lip * 0.58, 1.0],
    [outerR, -halfLen + lip * 1.35, 1.0],
    // Smooth outer cylindrical barrel with subtle central swell
    [outerR, -0.34, 1.0],
    [outerR * 1.045, -0.18, 0.98],
    [outerR * 1.075, 0.0, 0.96],
    [outerR * 1.045, 0.18, 0.98],
    [outerR, 0.34, 1.0],
    // Top rounded architectural lip bevel
    [outerR, halfLen - lip * 1.35, 1.0],
    [outerR - lip * 0.08, halfLen - lip * 0.58, 1.0],
    [outerR - lip * 0.42, halfLen - lip * 0.16, 1.0],
    [(boreR + outerR) * 0.55, halfLen, 1.0],
    [boreR + (outerR - boreR) * 0.28, halfLen - lip * 0.12, 0.94],
    // Top recessed dark cavity
    [boreR, halfLen - lip * 0.55, 0.76],
    [boreR, halfLen - lip * 1.4, 0.42],
    [boreR, halfLen - cavityDepth + 0.018, 0.14],
    [boreR * 0.85, halfLen - cavityDepth, 0.08],
    [0.002, halfLen - cavityDepth, 0.05],
  ];

  const lathePoints = profileSpec.map(([r, y]) => new THREE.Vector2(r, y));
  const radialSegments = 36;
  const armY = new THREE.LatheGeometry(lathePoints, radialSegments);

  // Paint cavity AO directly into vertex colors so recessed bores stay deep dark on every finish
  const vertCount = armY.attributes.position.count;
  const stride = profileSpec.length;
  const armColors = new Float32Array(vertCount * 3);
  for (let i = 0; i < vertCount; i++) {
    const ao = profileSpec[i % stride][2];
    armColors[i * 3] = ao;
    armColors[i * 3 + 1] = ao;
    armColors[i * 3 + 2] = ao;
  }
  armY.setAttribute("color", new THREE.BufferAttribute(armColors, 3));

  const armX = armY.clone();
  armX.rotateZ(Math.PI * 0.5);

  const armZ = armY.clone();
  armZ.rotateX(Math.PI * 0.5);

  // Subtle filleted central core softening the 3-way junction
  const hub = new THREE.SphereGeometry(outerR * 1.15, 28, 20);
  const hubColors = new Float32Array(hub.attributes.position.count * 3).fill(0.95);
  hub.setAttribute("color", new THREE.BufferAttribute(hubColors, 3));

  const merged = mergeSculptureGeometries([armY, armX, armZ, hub]);
  armY.dispose();
  armX.dispose();
  armZ.dispose();
  hub.dispose();
  return merged;
}

/**
 * High-contrast dark studio lightbox environment for crisp reflections on piano black & cobalt.
 */
function createBrutalistStudioEnv(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color("#0B0D14");

  const addPanel = (
    w: number,
    h: number,
    color: string,
    pos: [number, number, number],
    look: [number, number, number],
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    mesh.position.set(...pos);
    mesh.lookAt(...look);
    envScene.add(mesh);
  };

  // Sharp overhead studio strip softbox
  addPanel(14, 3.6, "#FFFFFF", [0, 7.5, 2.5], [0, 0, 0]);
  // Strong upper-left key reflector
  addPanel(7, 9, "#F2F6FF", [-8.5, 4.2, 4.5], [0, 0, 0]);
  // Crisp cool-blue right edge rim card
  addPanel(5.5, 11, "#9AB8FF", [8.8, 1.5, -2.5], [0, 0, 0]);
  // Subtle lower bounce strip so black undersides keep readable silhouettes
  addPanel(12, 4, "#3A4256", [0, -7.2, 3.0], [0, 0, 0]);

  const rt = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();

  for (const child of envScene.children) {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
  }

  return rt.texture;
}

/**
 * Hero 3D dark rounded studio stage (#111319, 20px SDF corners):
 * Renders 14 monumental hollow 3-axis architectural crosses in 3 brutalist studio finishes
 * (Glossy Piano Black, Ceramic White/Light Grey, Velox Glossy Cobalt) into an MSAA render target
 * and composites cleanly within `heroAnchor`'s DOMRect so zero geometry bleeds outside the frame.
 */
export class HeroNodesScene {
  private readonly offscreenScene = new THREE.Scene();
  private readonly heroCamera = new THREE.PerspectiveCamera(HERO_CAMERA_FOV, 16 / 9, 0.2, 60);
  private readonly clusterGroup = new THREE.Group();

  readonly compositeScene = new THREE.Scene();
  private readonly compositeMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly compositeMaterial: THREE.ShaderMaterial;

  private renderTarget: THREE.WebGLRenderTarget;
  private readonly useHalfFloat: boolean;
  private rtW = 1024;
  private rtH = 576;

  private readonly bodies: CrossBody[] = [];
  private readonly crossGeometry: THREE.BufferGeometry;
  private readonly materials: THREE.Material[] = [];
  private readonly accentMaterial: THREE.MeshPhysicalMaterial;
  private readonly envTexture: THREE.Texture;

  private readonly raycaster = new THREE.Raycaster();
  private readonly interactionPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private readonly rayHit = new THREE.Vector3();
  private readonly prevRayHit = new THREE.Vector3();
  private readonly pointerVelWorld = new THREE.Vector3();
  private readonly tmpPointerNdc = new THREE.Vector2();
  private readonly tmpDelta = new THREE.Vector3();
  private readonly tmpForce = new THREE.Vector3();
  private readonly tmpAxis = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  private readonly targetAccentColor = new THREE.Color(ACCENT_PALETTE[0].main);
  private readonly targetAccentEmissive = new THREE.Color(ACCENT_PALETTE[0].emissive);
  private accentIndex = 0;
  private pulseGlow = 0;

  private anchorEl: HTMLElement | null = null;
  private hasPrevRay = false;
  private visibilityAlpha = 1;

  constructor(renderer: THREE.WebGLRenderer) {
    this.useHalfFloat = Boolean(
      renderer.capabilities.isWebGL2 && renderer.extensions.has("EXT_color_buffer_float"),
    );

    this.envTexture = createBrutalistStudioEnv(renderer);
    this.offscreenScene.environment = this.envTexture;
    this.offscreenScene.background = new THREE.Color("#111319");
    this.offscreenScene.add(this.clusterGroup);

    this.heroCamera.position.set(0, 0, HERO_CAMERA_Z);
    this.heroCamera.lookAt(0, 0, 0);

    this.setupLighting();

    this.crossGeometry = createHollowCrossGeometry();
    this.accentMaterial = new THREE.MeshPhysicalMaterial({
      color: ACCENT_PALETTE[0].main,
      roughness: 0.14,
      metalness: 0.08,
      clearcoat: 0.78,
      clearcoatRoughness: 0.1,
      emissive: ACCENT_PALETTE[0].emissive,
      emissiveIntensity: 0.18,
      envMapIntensity: 1.45,
      vertexColors: true,
    });

    this.buildBodies();

    this.renderTarget = this.createHeroTarget(this.rtW, this.rtH);

    this.compositeMaterial = new THREE.ShaderMaterial({
      vertexShader: HERO_COMPOSITE_VERT,
      fragmentShader: HERO_COMPOSITE_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uHeroTex: { value: this.renderTarget.texture },
        uSizePx: { value: new THREE.Vector2(1024, 576) },
        uRadiusPx: { value: HERO_CORNER_RADIUS_PX },
        uOpacity: { value: 1 },
        uPulseGlow: { value: 0 },
        uAccentGlow: { value: new THREE.Color(ACCENT_PALETTE[0].main) },
      },
    });

    this.compositeMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.compositeMaterial);
    this.compositeMesh.frustumCulled = false;
    this.compositeScene.add(this.compositeMesh);
  }

  private createHeroTarget(w: number, h: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: this.useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 4,
    });
  }

  private ensureTargetSize(pixelW: number, pixelH: number): void {
    const targetW = clamp(Math.round(pixelW), 256, 2048);
    const targetH = clamp(Math.round(pixelH), 180, 1400);
    if (Math.abs(targetW - this.rtW) < 24 && Math.abs(targetH - this.rtH) < 24) return;

    this.rtW = targetW;
    this.rtH = targetH;
    this.renderTarget.dispose();
    this.renderTarget = this.createHeroTarget(this.rtW, this.rtH);
    this.compositeMaterial.uniforms.uHeroTex.value = this.renderTarget.texture;
  }

  setAnchor(el: HTMLElement | null): void {
    this.anchorEl = el;
  }

  /**
   * Fires a radial physics impulse + quaternion spin burst across all 14 crosses
   * and smoothly cycles the 4 accent crosses (Cobalt -> Claude -> Codex -> Cobalt).
   */
  triggerPulse(): void {
    this.accentIndex = (this.accentIndex + 1) % ACCENT_PALETTE.length;
    const next = ACCENT_PALETTE[this.accentIndex];
    this.targetAccentColor.set(next.main);
    this.targetAccentEmissive.set(next.emissive);
    this.pulseGlow = 1.0;

    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      this.tmpDelta.copy(b.position);
      if (this.tmpDelta.lengthSq() < 0.01) {
        this.tmpDelta.set(Math.cos(i), Math.sin(i), 0.3);
      }
      this.tmpDelta.normalize();

      // Strong radial burst + lively rotational kick
      const strength = 4.6 + (i % 4) * 0.75;
      b.velocity.addScaledVector(this.tmpDelta, strength);
      b.velocity.z += (i % 2 === 0 ? 1 : -1) * 1.4;

      b.angularVelocity.set(
        (Math.sin(i * 2.7 + 0.5) * 4.2),
        (Math.cos(i * 1.9 - 0.3) * 4.2),
        (Math.sin(i * 3.1 + 1.2) * 3.2),
      );
    }
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight("#DCE5FA", "#121622", 0.55);
    this.offscreenScene.add(hemi);

    const key = new THREE.DirectionalLight("#FFFFFF", 2.75);
    key.position.set(-5.2, 6.8, 7.5);
    this.offscreenScene.add(key);

    const rim = new THREE.DirectionalLight("#B5CDFF", 1.9);
    rim.position.set(7.2, 2.5, -4.8);
    this.offscreenScene.add(rim);

    const lowFill = new THREE.DirectionalLight("#5B6A8C", 0.65);
    lowFill.position.set(2.5, -6.5, 4.5);
    this.offscreenScene.add(lowFill);
  }

  private buildBodies(): void {
    // Strictly 3 brutalist studio finishes
    const pianoBlack = new THREE.MeshPhysicalMaterial({
      color: "#0C0E14",
      roughness: 0.08,
      metalness: 0.16,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.75,
      vertexColors: true,
    });

    const ceramicWhite = new THREE.MeshPhysicalMaterial({
      color: "#EAECEF",
      roughness: 0.48,
      metalness: 0.02,
      clearcoat: 0.12,
      clearcoatRoughness: 0.35,
      envMapIntensity: 0.85,
      vertexColors: true,
    });

    const architecturalGrey = new THREE.MeshPhysicalMaterial({
      color: "#BFC4CE",
      roughness: 0.52,
      metalness: 0.05,
      clearcoat: 0.1,
      clearcoatRoughness: 0.38,
      envMapIntensity: 0.85,
      vertexColors: true,
    });

    this.materials.push(pianoBlack, ceramicWhite, architecturalGrey, this.accentMaterial);

    // 14 monumental hollow 3-axis crosses: 5 Piano Black, 5 Ceramic/Grey, 4 Velox Accent
    const specs: readonly {
      mat: THREE.Material;
      scale: number;
      home: [number, number, number];
    }[] = [
      { mat: this.accentMaterial, scale: 1.18, home: [-0.25, 0.15, 0.38] },
      { mat: pianoBlack, scale: 1.16, home: [1.22, 0.55, 0.08] },
      { mat: ceramicWhite, scale: 1.14, home: [-1.42, -0.32, 0.15] },
      { mat: pianoBlack, scale: 1.08, home: [0.68, -0.82, 0.25] },
      { mat: this.accentMaterial, scale: 1.06, home: [-2.35, 0.58, -0.15] },
      { mat: architecturalGrey, scale: 1.1, home: [2.42, -0.35, -0.05] },
      { mat: ceramicWhite, scale: 1.04, home: [-0.72, 1.18, -0.2] },
      { mat: pianoBlack, scale: 1.02, home: [1.88, 1.12, -0.25] },
      { mat: this.accentMaterial, scale: 0.98, home: [-1.92, -1.08, -0.18] },
      { mat: ceramicWhite, scale: 1.0, home: [0.18, -1.25, -0.22] },
      { mat: pianoBlack, scale: 0.96, home: [-3.05, -0.22, -0.35] },
      { mat: architecturalGrey, scale: 0.95, home: [3.08, 0.45, -0.3] },
      { mat: this.accentMaterial, scale: 0.92, home: [1.62, -1.16, -0.28] },
      { mat: pianoBlack, scale: 0.9, home: [-1.15, 0.38, -0.68] },
    ];

    specs.forEach((spec, idx) => {
      const mesh = new THREE.Mesh(this.crossGeometry, spec.mat);
      mesh.scale.setScalar(spec.scale);

      const pos = new THREE.Vector3(...spec.home);
      mesh.position.copy(pos);

      const euler = new THREE.Euler(0.45 + idx * 0.68, 0.3 + idx * 1.12, 0.2 + idx * 0.54);
      mesh.quaternion.setFromEuler(euler);
      this.clusterGroup.add(mesh);

      const idleAxis = new THREE.Vector3(
        Math.sin(idx * 1.7 + 0.3),
        Math.cos(idx * 2.1 + 1.0),
        Math.sin(idx * 1.2 - 0.8),
      ).normalize();

      const colliderRadius = 0.72 * spec.scale;
      this.bodies.push({
        mesh,
        position: pos,
        velocity: new THREE.Vector3(),
        homeOffset: new THREE.Vector3(...spec.home),
        angularVelocity: new THREE.Vector3(),
        idleAxis,
        idleSpeed: 0.16 + (idx % 5) * 0.045,
        radius: colliderRadius,
        mass: 0.9 + colliderRadius * 0.85,
        baseScale: spec.scale,
        phase: idx * 0.71,
      });
    });
  }

  updateAndRender(params: {
    renderer: THREE.WebGLRenderer;
    dt: number;
    time: number;
    viewportW: number;
    viewportH: number;
    frustumW: number;
    frustumH: number;
    dpr: number;
    pointerClientX: number;
    pointerClientY: number;
    pointerActive: boolean;
    heroEnterProgress: number;
    scrollY: number;
    scrollVelocity: number;
    audioAmp: number;
    reducedMotion: boolean;
  }): boolean {
    const {
      renderer,
      dt,
      time,
      viewportW,
      viewportH,
      frustumW,
      frustumH,
      dpr,
      pointerClientX,
      pointerClientY,
      pointerActive,
      heroEnterProgress,
      scrollY,
      scrollVelocity,
      audioAmp,
      reducedMotion,
    } = params;

    // Resolve hero window bounds in viewport CSS pixels
    let left = viewportW * 0.04;
    let top = viewportH * 0.28 - scrollY;
    let width = viewportW * 0.92;
    let height = viewportH * 0.58;

    if (this.anchorEl && this.anchorEl.isConnected) {
      const rect = this.anchorEl.getBoundingClientRect();
      left = rect.left;
      top = rect.top;
      width = rect.width;
      height = rect.height;
    }

    const pad = 120;
    const inViewport =
      width > 12 &&
      height > 12 &&
      top + height > -pad &&
      top < viewportH + pad &&
      left + width > -pad &&
      left < viewportW + pad;

    const exitFade = heroEnterProgress > 0 ? 1 - smoothstep(0.86, 1.0, heroEnterProgress) : 1;
    const targetAlpha = inViewport ? exitFade : 0;
    this.visibilityAlpha = damp(this.visibilityAlpha, targetAlpha, 12, dt);

    if (!inViewport || this.visibilityAlpha < 0.008) {
      return false;
    }

    // Smooth accent color transition when triggerPulse() cycles finishes
    const colorLerp = 1 - Math.exp(-5.5 * dt);
    this.accentMaterial.color.lerp(this.targetAccentColor, colorLerp);
    this.accentMaterial.emissive.lerp(this.targetAccentEmissive, colorLerp);
    this.pulseGlow = damp(this.pulseGlow, 0, 2.4, dt);

    // Match offscreen telephoto camera aspect to the exact hero window aspect
    const boxAspect = Math.max(0.45, width / Math.max(1, height));
    if (Math.abs(this.heroCamera.aspect - boxAspect) > 0.004) {
      this.heroCamera.aspect = boxAspect;
      this.heroCamera.updateProjectionMatrix();
    }

    // Keep offscreen render target crisp at window pixel resolution * dpr
    this.ensureTargetSize(width * dpr, height * dpr);

    // Compute monumental cluster scale so crosses fill the frame densely on desktop & mobile
    const halfFovRad = THREE.MathUtils.degToRad(HERO_CAMERA_FOV * 0.5);
    const visH = 2 * Math.tan(halfFovRad) * HERO_CAMERA_Z;
    const visW = visH * boxAspect;
    const fitScale = clamp(Math.min(visW / 6.1, visH / 3.25), 0.72, 1.38);
    const clusterScale = fitScale * (1 + audioAmp * 0.025);
    this.clusterGroup.scale.setScalar(clusterScale);

    // Raycast pointer inside hero window NDC space
    let pointerInLocal = false;
    if (pointerActive && !reducedMotion) {
      const localNdcX = ((pointerClientX - left) / Math.max(1, width)) * 2 - 1;
      const localNdcY = -(((pointerClientY - top) / Math.max(1, height)) * 2 - 1);
      if (Math.abs(localNdcX) <= 1.25 && Math.abs(localNdcY) <= 1.25) {
        this.tmpPointerNdc.set(localNdcX, localNdcY);
        this.raycaster.setFromCamera(this.tmpPointerNdc, this.heroCamera);
        if (this.raycaster.ray.intersectPlane(this.interactionPlane, this.rayHit)) {
          this.rayHit.divideScalar(Math.max(0.1, clusterScale));
          if (this.hasPrevRay) {
            this.pointerVelWorld
              .subVectors(this.rayHit, this.prevRayHit)
              .divideScalar(Math.max(0.008, dt));
            this.pointerVelWorld.clampLength(0, 16);
          } else {
            this.pointerVelWorld.set(0, 0, 0);
            this.hasPrevRay = true;
          }
          this.prevRayHit.copy(this.rayHit);
          pointerInLocal = true;
        }
      } else {
        this.hasPrevRay = false;
      }
    } else {
      this.hasPrevRay = false;
      this.pointerVelWorld.set(0, 0, 0);
    }

    // N-body elastic physics step
    const stepDt = Math.min(dt, 0.033);
    const substeps = reducedMotion ? 1 : 2;
    const h = stepDt / substeps;
    const motionScale = reducedMotion ? 0.18 : 1.0;

    // Adapt home spread slightly to box aspect so crosses fill wide or narrow windows evenly
    const spreadX = clamp(boxAspect / 2.05, 0.56, 1.15);
    const spreadY = clamp(1.9 / Math.max(0.75, boxAspect), 0.72, 1.35);

    for (let s = 0; s < substeps; s++) {
      for (const b of this.bodies) {
        const ox = b.homeOffset.x * spreadX + Math.sin(time * 0.45 + b.phase) * 0.12 * motionScale;
        const oy = b.homeOffset.y * spreadY + Math.cos(time * 0.4 + b.phase * 1.25) * 0.12 * motionScale;
        const oz = b.homeOffset.z + Math.sin(time * 0.32 + b.phase * 0.7) * 0.1 * motionScale;

        // Cohesive architectural gravity pulling tightly toward studio composition
        this.tmpForce.set(ox - b.position.x, oy - b.position.y, oz - b.position.z).multiplyScalar(7.4);
        this.tmpForce.addScaledVector(b.position, -1.65);

        // Gentle vertical scroll inertia
        this.tmpForce.y += clamp(scrollVelocity * 0.025, -2.2, 2.2) * motionScale;

        // Cursor raycast repulsion + tangential torque
        if (pointerInLocal) {
          this.tmpDelta.subVectors(b.position, this.rayHit);
          const distSq = this.tmpDelta.lengthSq();
          const repelRadius = 1.65 + b.radius;
          if (distSq < repelRadius * repelRadius && distSq > 1e-5) {
            const dist = Math.sqrt(distSq);
            const falloff = 1 - dist / repelRadius;
            const push = falloff * falloff * (28.0 + this.pointerVelWorld.length() * 1.5);
            this.tmpDelta.divideScalar(dist);
            this.tmpForce.addScaledVector(this.tmpDelta, push);
            this.tmpForce.z += (b.position.z >= 0 ? 1 : -1) * falloff * 4.5;

            this.tmpAxis.crossVectors(this.tmpDelta, this.pointerVelWorld);
            b.angularVelocity.addScaledVector(this.tmpAxis, falloff * h * 0.55);
          }
        }

        b.velocity.addScaledVector(this.tmpForce, h / b.mass);
        b.velocity.multiplyScalar(Math.exp(-3.4 * h));
        b.position.addScaledVector(b.velocity, h);
      }

      // Pairwise elastic collisions keep all 14 sculptural crosses crisp and non-clipping
      const count = this.bodies.length;
      for (let i = 0; i < count; i++) {
        const a = this.bodies[i];
        for (let j = i + 1; j < count; j++) {
          const b = this.bodies[j];
          this.tmpDelta.subVectors(b.position, a.position);
          const minDist = a.radius + b.radius - 0.04;
          const distSq = this.tmpDelta.lengthSq();
          if (distSq < minDist * minDist && distSq > 1e-6) {
            const dist = Math.sqrt(distSq);
            const nx = this.tmpDelta.x / dist;
            const ny = this.tmpDelta.y / dist;
            const nz = this.tmpDelta.z / dist;
            const overlap = minDist - dist;

            const invMassA = 1 / a.mass;
            const invMassB = 1 / b.mass;
            const invSum = invMassA + invMassB;

            const sep = (overlap * 0.78) / invSum;
            a.position.x -= nx * sep * invMassA;
            a.position.y -= ny * sep * invMassA;
            a.position.z -= nz * sep * invMassA;
            b.position.x += nx * sep * invMassB;
            b.position.y += ny * sep * invMassB;
            b.position.z += nz * sep * invMassB;

            const rvx = b.velocity.x - a.velocity.x;
            const rvy = b.velocity.y - a.velocity.y;
            const rvz = b.velocity.z - a.velocity.z;
            const velAlongNormal = rvx * nx + rvy * ny + rvz * nz;
            if (velAlongNormal < 0) {
              const restitution = 0.56;
              const jImp = (-(1 + restitution) * velAlongNormal) / invSum;
              a.velocity.x -= nx * jImp * invMassA;
              a.velocity.y -= ny * jImp * invMassA;
              a.velocity.z -= nz * jImp * invMassA;
              b.velocity.x += nx * jImp * invMassB;
              b.velocity.y += ny * jImp * invMassB;
              b.velocity.z += nz * jImp * invMassB;

              const spinKick = Math.min(1.5, Math.abs(velAlongNormal) * 0.32);
              a.angularVelocity.x += ny * spinKick;
              a.angularVelocity.y -= nx * spinKick;
              b.angularVelocity.x -= ny * spinKick;
              b.angularVelocity.y += nx * spinKick;
            }
          }
        }
      }
    }

    // Apply transforms & quaternion rotation integration
    for (const b of this.bodies) {
      b.mesh.position.copy(b.position);
      const pulseScale = b.baseScale * (1 + audioAmp * 0.03 * Math.sin(time * 4 + b.phase));
      b.mesh.scale.setScalar(pulseScale);

      b.angularVelocity.multiplyScalar(Math.exp(-2.6 * stepDt));
      this.tmpAxis
        .copy(b.idleAxis)
        .multiplyScalar(b.idleSpeed * motionScale)
        .add(b.angularVelocity);

      const angle = this.tmpAxis.length() * stepDt;
      if (angle > 1e-5) {
        this.tmpAxis.normalize();
        this.tmpQuat.setFromAxisAngle(this.tmpAxis, angle);
        b.mesh.quaternion.premultiply(this.tmpQuat);
        b.mesh.quaternion.normalize();
      }
    }

    // 1. Render 3D crosses into MSAA offscreen target (preserving renderer clear state)
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearColor = renderer.getClearColor(new THREE.Color());
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.autoClear = true;
    renderer.setRenderTarget(this.renderTarget);
    renderer.render(this.offscreenScene, this.heroCamera);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    renderer.autoClear = prevAutoClear;

    // 2. Align rounded-rect composite quad pixel-for-pixel to heroAnchor DOMRect at z = 0
    const worldW = (width / Math.max(1, viewportW)) * frustumW;
    const worldH = (height / Math.max(1, viewportH)) * frustumH;
    const worldX = ((left + width * 0.5) / Math.max(1, viewportW) - 0.5) * frustumW;
    const worldY = (0.5 - (top + height * 0.5) / Math.max(1, viewportH)) * frustumH;

    this.compositeMesh.position.set(worldX, worldY, 0);
    this.compositeMesh.scale.set(worldW, worldH, 1);

    this.compositeMaterial.uniforms.uSizePx.value.set(width, height);
    this.compositeMaterial.uniforms.uOpacity.value = clamp(this.visibilityAlpha, 0, 1);
    this.compositeMaterial.uniforms.uPulseGlow.value = this.pulseGlow;
    this.compositeMaterial.uniforms.uAccentGlow.value.copy(this.accentMaterial.color);

    return true;
  }

  dispose(): void {
    this.crossGeometry.dispose();
    for (const mat of this.materials) mat.dispose();
    this.envTexture.dispose();
    this.renderTarget.dispose();
    this.compositeMesh.geometry.dispose();
    this.compositeMaterial.dispose();
  }
}
