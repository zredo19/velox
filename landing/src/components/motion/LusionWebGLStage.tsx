
import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { RIBBON_AO_THRESHOLD, RIBBON_CURVE_SAMPLES } from "@/components/motion/ribbon-path";
import {
  featuredCardFragmentShader,
  featuredCardVertexShader,
  reelFragmentShader,
  reelVertexShader,
  ribbonFragmentShader,
  ribbonTipFragmentShader,
  ribbonTipVertexShader,
  ribbonVertexShader,
} from "@/components/motion/stage-shaders";
import { REEL_SLIDE_EVENT, REEL_SLIDES } from "@/components/showcase/reel-slides";
import {
  ScalarDynamics,
  Vec3Dynamics,
  clamp,
  easeExpoOut,
  easeQuadInOut,
  fit,
  saturate,
} from "@/lib/second-order-dynamics";
import { prefersReducedMotion } from "@/lib/motion";

const SLIDE_HOLD = 4.2; // seconds each slide stays before cross-fading
const SLIDE_FADE = 1.1;

// The reel only ever rests in two states (thumbnail / stage). Crossing these scrub
// thresholds launches a timed flight there; hysteresis avoids flip-flopping.
const REEL_GO = 0.24;
const REEL_BACK = 0.1;
const REEL_OMEGA = 5.1; // spring stiffness (critically damped): ~1 s flight

// Raw sRGB colors (shaders skip color management on purpose)
const RIBBON_START = new THREE.Vector3(0.49, 0.34, 0.84); // Velox violet #7C57D6
const RIBBON_END = new THREE.Vector3(0.95, 0.58, 0.8); // soft orchid pink #F294CC
const REEL_TINT = new THREE.Vector3(0.56, 0.4, 0.86);

const CARD_HOVER_THRESHOLDS = [0, 0.2, 0.3];

interface RibbonState {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null;
  points: Float32Array; // sampled centerline, section-local px (x, y)
  aos: Float32Array; // per-sample crossing AO
  count: number;
  width: number;
  sectionDocTop: number;
  scrollStart: number;
  scrollSpan: number;
}

interface ReelLayout {
  ready: boolean;
  thumb: { left: number; top: number; width: number; height: number } | null;
  trackTop: number;
  trackH: number;
  frameLeft: number;
  frameW: number;
  frameH: number;
}

interface WebGLCardEntry {
  el: HTMLElement;
  src: string;
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  zoomMotion: ScalarDynamics;
  focusPosMotion: Vec3Dynamics;
  shiftXYTarget: THREE.Vector2;
  shiftXY: THREE.Vector2;
  showTime: number;
  hoverRatio: number;
  isHover: boolean;
  hasTexture: boolean;
}

/**
 * Single WebGL renderer (z-index 2, above the z-index 1 fluid cursor and behind z-index 3 DOM copy):
 *  1. Sunset ribbon: exact Lusion sweeping loop around the reel thumbnail and diagonal glide
 *     behind the approach copy, rendered in sunset crimson-to-coral with dynamic crossing AO.
 *  2. Reel morph: the duotone thumbnail peels off and flies into the pinned stage like a sheet
 *     of liquid (spring-timed, never parked half-way), lands in full color and cycles captures.
 *  3. Featured Work cards: Lusion-grade WebGL planes with SDF rounded mask growth, lateral
 *     fan-in + rotation reveal, scroll-velocity barrel warp, SecondOrderDynamics spring zoom,
 *     kinetic focus micro-pulse, and 8-step 3D depth relief parallax.
 *  4. Portal rings + ember particles for the "IA verificable" tunnel and dark band.
 */
export const LusionWebGLStage: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { pointerRef, scrollYRef, viewportRef, addFrameListener, addLayoutListener } =
    useMotionEngine();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reduced = prefersReducedMotion();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }

    const root = document.documentElement;
    root.classList.add("webgl-ready");

    let vw = viewportRef.current.w;
    let vh = viewportRef.current.h;
    const dprCap = () => Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dprCap());
    renderer.setSize(vw, vh, false);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;

    // ------------------------------------------------------------------
    // Pixel-space overlay scene (ribbon + reel + featured cards)
    // ------------------------------------------------------------------
    const flatScene = new THREE.Scene();
    const flatCamera = new THREE.OrthographicCamera(0, vw, 0, vh, -10, 10);
    flatCamera.position.z = 5;

    const ribbonGroup = new THREE.Group();
    flatScene.add(ribbonGroup);

    const ribbonMaterial = new THREE.ShaderMaterial({
      vertexShader: ribbonVertexShader,
      fragmentShader: ribbonFragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uShowRatio: { value: 0 },
        uAoThreshold: { value: RIBBON_AO_THRESHOLD },
        uOpacity: { value: 1 },
        uColorStart: { value: RIBBON_START },
        uColorEnd: { value: RIBBON_END },
      },
    });

    const tipMaterial = new THREE.ShaderMaterial({
      vertexShader: ribbonTipVertexShader,
      fragmentShader: ribbonTipFragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTipRatio: { value: 0 },
        uTipAo: { value: 1 },
        uOpacity: { value: 1 },
        uColorStart: { value: RIBBON_START },
        uColorEnd: { value: RIBBON_END },
      },
    });
    const tipMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), tipMaterial);
    tipMesh.frustumCulled = false;
    tipMesh.renderOrder = 2;
    ribbonGroup.add(tipMesh);

    const ribbon: RibbonState = {
      mesh: null,
      points: new Float32Array(0),
      aos: new Float32Array(0),
      count: 0,
      width: 34,
      sectionDocTop: 0,
      scrollStart: 0,
      scrollSpan: 1000,
    };

    // ---------------- Reel morph plane ----------------
    const loader = new THREE.TextureLoader();
    const blank = new THREE.DataTexture(new Uint8Array([22, 16, 34, 255]), 1, 1);
    blank.needsUpdate = true;
    const slideTextures: (THREE.Texture | null)[] = REEL_SLIDES.map(() => null);
    const slideAspects: number[] = REEL_SLIDES.map(() => 2);

    const reelMaterial = new THREE.ShaderMaterial({
      vertexShader: reelVertexShader,
      fragmentShader: reelFragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uShowRatio: { value: 0 },
        uVelocity: { value: 0 },
        uFromCenter: { value: new THREE.Vector2() },
        uFromSize: { value: new THREE.Vector2(1, 1) },
        uToCenter: { value: new THREE.Vector2() },
        uToSize: { value: new THREE.Vector2(1, 1) },
        uTexA: { value: blank as THREE.Texture },
        uTexB: { value: blank as THREE.Texture },
        uAspectA: { value: 2 },
        uAspectB: { value: 2 },
        uMix: { value: 0 },
        uRadius: { value: 22 },
        uTint: { value: REEL_TINT },
        uOpacity: { value: 1 },
        uHover: { value: 0 },
        uPointer: { value: new THREE.Vector2(0.5, 0.5) },
        uTime: { value: 0 },
      },
    });
    const reelMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 64, 40), reelMaterial);
    reelMesh.frustumCulled = false;
    reelMesh.renderOrder = 10;
    reelMesh.visible = false;
    flatScene.add(reelMesh);

    let reelReady = false;
    REEL_SLIDES.forEach((slide, i) => {
      loader.load(slide.src, (tex) => {
        tex.colorSpace = THREE.NoColorSpace;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        const img = tex.image as HTMLImageElement;
        slideAspects[i] = img.width / Math.max(1, img.height);
        slideTextures[i] = tex;
        if (i === 0) {
          reelMaterial.uniforms.uTexA.value = tex;
          reelMaterial.uniforms.uTexB.value = tex;
          reelMaterial.uniforms.uAspectA.value = slideAspects[0];
          reelMaterial.uniforms.uAspectB.value = slideAspects[0];
          reelReady = true;
        }
      });
    });

    // ---------------- Featured Work WebGL Cards ----------------
    const cardGroup = new THREE.Group();
    flatScene.add(cardGroup);
    const sharedCardGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
    const cardTexCache = new Map<string, { tex: THREE.Texture; w: number; h: number }>();
    const cardTexLoading = new Set<string>();
    const cardEntries = new Map<HTMLElement, WebGLCardEntry>();
    const sharedResolution = new THREE.Vector2(
      renderer.domElement.width,
      renderer.domElement.height
    );

    const ensureCardTexture = (src: string) => {
      if (cardTexCache.has(src) || cardTexLoading.has(src)) return;
      cardTexLoading.add(src);
      loader.load(src, (tex) => {
        tex.colorSpace = THREE.NoColorSpace;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        const img = tex.image as HTMLImageElement;
        const entry = { tex, w: img.width || 1280, h: img.height || 832 };
        cardTexCache.set(src, entry);
        cardTexLoading.delete(src);
        // Bind to any card waiting for this src
        cardEntries.forEach((card) => {
          if (card.src === src) {
            card.mesh.material.uniforms.uTexture.value = entry.tex;
            card.mesh.material.uniforms.uTextureSize.value.set(entry.w, entry.h);
            card.hasTexture = true;
            card.el.dataset.glReady = "1";
          }
        });
      });
    };

    const syncFeaturedCards = () => {
      const domNodes = Array.from(
        document.querySelectorAll<HTMLElement>(".project-item-main[data-webgl-card-src]")
      );
      const activeSet = new Set(domNodes);

      // Remove unmounted cards (e.g. when filter changes)
      cardEntries.forEach((entry, el) => {
        if (!activeSet.has(el)) {
          cardGroup.remove(entry.mesh);
          entry.mesh.material.dispose();
          delete el.dataset.glReady;
          cardEntries.delete(el);
        }
      });

      domNodes.forEach((el, idx) => {
        const src = el.dataset.webglCardSrc || "";
        if (!src) return;
        const r = docRect(el);
        if (!r || r.width < 10 || r.height < 10) return;

        let entry = cardEntries.get(el);
        if (!entry) {
          const mat = new THREE.ShaderMaterial({
            vertexShader: featuredCardVertexShader,
            fragmentShader: featuredCardFragmentShader,
            transparent: true,
            depthTest: false,
            depthWrite: false,
            side: THREE.DoubleSide,
            uniforms: {
              uCenter: { value: new THREE.Vector2() },
              uSize: { value: new THREE.Vector2(r.width, r.height) },
              uOffset: { value: new THREE.Vector2(0, 0) },
              uRotation: { value: 0 },
              uTexture: { value: blank as THREE.Texture },
              uTextureSize: { value: new THREE.Vector2(1280, 832) },
              uDomSize: { value: new THREE.Vector2(r.width, r.height) },
              uResolution: { value: sharedResolution },
              uShowRatio: { value: reduced ? 1 : 0 },
              uZoomRatio: { value: 0 },
              uFocusPos: { value: new THREE.Vector3(0, 0, -1) },
              uShiftXY: { value: new THREE.Vector2(0, 0) },
              uRippleStrength: { value: 0 },
              uRadius: { value: 18 },
              uHover: { value: 0 },
            },
          });
          const mesh = new THREE.Mesh(sharedCardGeo, mat);
          mesh.frustumCulled = false;
          mesh.renderOrder = 15;
          mesh.visible = false;
          cardGroup.add(mesh);

          entry = {
            el,
            src,
            index: Number(el.dataset.cardIndex ?? idx),
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            mesh,
            zoomMotion: new ScalarDynamics(0, 2.2, 0.7, 3),
            focusPosMotion: new Vec3Dynamics(0, 0, -1, 1.0, 0.6, 2),
            shiftXYTarget: new THREE.Vector2(0, 0),
            shiftXY: new THREE.Vector2(0, 0),
            showTime: reduced ? 2 : 0,
            hoverRatio: 0,
            isHover: false,
            hasTexture: false,
          };
          cardEntries.set(el, entry);
        }

        entry.index = Number(el.dataset.cardIndex ?? idx);
        entry.left = r.left;
        entry.top = r.top;
        entry.width = r.width;
        entry.height = r.height;
        entry.mesh.material.uniforms.uSize.value.set(r.width, r.height);
        entry.mesh.material.uniforms.uDomSize.value.set(r.width, r.height);

        if (entry.src !== src) {
          entry.src = src;
          entry.hasTexture = false;
          delete el.dataset.glReady;
        }
        const cached = cardTexCache.get(src);
        if (cached) {
          entry.mesh.material.uniforms.uTexture.value = cached.tex;
          entry.mesh.material.uniforms.uTextureSize.value.set(cached.w, cached.h);
          entry.hasTexture = true;
          el.dataset.glReady = "1";
        } else {
          ensureCardTexture(src);
        }
      });
    };

    // ------------------------------------------------------------------
    // Perspective scene (portal tunnel + ember particles)
    // ------------------------------------------------------------------
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, vw / Math.max(1, vh), 0.1, 120);
    camera.position.set(0, 0, 14);

    const portalGroup = new THREE.Group();
    portalGroup.visible = false;
    scene.add(portalGroup);
    const RING_COUNT = 22;
    const portalRings: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>[] = [];
    const ringBaseGeo = new THREE.TorusGeometry(3.4, 0.036, 12, 6);
    for (let i = 0; i < RING_COUNT; i++) {
      const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 });
      mat.color.setHSL(0.73 + (i / RING_COUNT) * 0.15, 0.78, 0.7 + (i % 2) * 0.06);
      const ring = new THREE.Mesh(ringBaseGeo, mat);
      ring.position.z = -i * 2.2;
      ring.rotation.z = i * 0.24;
      portalGroup.add(ring);
      portalRings.push(ring);
    }

    const PARTICLE_COUNT = 240;
    const pPositions = new Float32Array(PARTICLE_COUNT * 3);
    const pColors = new Float32Array(PARTICLE_COUNT * 3);
    const embers = [new THREE.Color("#C9A6F2"), new THREE.Color("#F2A3D5"), new THREE.Color("#EDE4FF")];
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      pPositions[i * 3] = (Math.random() - 0.5) * 26;
      pPositions[i * 3 + 1] = (Math.random() - 0.5) * 18;
      pPositions[i * 3 + 2] = (Math.random() - 0.5) * 22 - 3;
      const c = embers[i % 3];
      pColors[i * 3] = c.r;
      pColors[i * 3 + 1] = c.g;
      pColors[i * 3 + 2] = c.b;
    }
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute("position", new THREE.BufferAttribute(pPositions, 3));
    particleGeo.setAttribute("color", new THREE.BufferAttribute(pColors, 3));
    const particleMat = new THREE.PointsMaterial({
      size: 0.09,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const particles = new THREE.Points(particleGeo, particleMat);
    scene.add(particles);

    // ------------------------------------------------------------------
    // Layout (read phase only): sections, reel rects, ribbon geometry, cards
    // ------------------------------------------------------------------
    const sections = { portalTop: 0, portalBottom: 0, darkTop: 0, darkBottom: 0, contactTop: 0 };
    const reelLayout: ReelLayout = {
      ready: false,
      thumb: null,
      trackTop: 0,
      trackH: 0,
      frameLeft: 0,
      frameW: 0,
      frameH: 0,
    };
    let resizePending = true;

    const buildRibbon = () => {
      const sec = docRect(document.getElementById("approach"));
      if (!sec || sec.height < 50) return;

      const title = docRect(document.getElementById("approach-title"));
      const thumb = reelLayout.thumb;
      const copy = docRect(document.getElementById("reel-copy"));
      if (!title || !copy) return;

      const hasThumb = Boolean(thumb && thumb.width > 40 && vw > 812);

      // Isotropic Lusion curve scaling (identical sweeping proportions & loop direction):
      // In RIBBON_CURVE_SAMPLES (x right 0..1, y up 0..0.711):
      //   - Loop sits in x ∈ [0.093, 0.325], y ∈ [0.191, 0.415] (center ≈ 0.21, 0.303)
      //   - Crossing is at x ≈ 0.318, y ≈ 0.415 (just above top-center of thumb)
      //   - Right arch glides across x ∈ [0.45, 0.75], y ∈ [0.39, 0.235] behind copy/buttons
      //   - Right wave dips & cascades down at x ∈ [0.85, 1.01], y ∈ [0.247, -0.007]
      let scale: number;
      let originX: number;
      let originY: number; // screen y corresponding to curve y = 0 (section-local)

      if (hasThumb && thumb) {
        // Fit loop height (0.224 * scale) cleanly around thumb with ~36px breathing overhang
        // while matching viewport width (~1.06 * vw) so the right tail sweeps gracefully off-edge.
        const thumbScale = (thumb.height + clamp(vw * 0.055, 48, 86)) / 0.224;
        scale = Math.max(vw * 1.04, Math.min(vw * 1.2, thumbScale));
        // Place loop left (x=0.093) just slightly outside thumb.left so it wraps the left edge
        const loopLeftX = thumb.left - clamp(vw * 0.022, 18, 36);
        originX = loopLeftX - 0.0935 * scale;
        // Place loop vertical center (y=0.303) right on the vertical center of thumb
        const thumbCenterLocalY = thumb.top - sec.top + thumb.height * 0.5;
        originY = thumbCenterLocalY + 0.303 * scale;
      } else {
        scale = vw * 1.15;
        originX = -0.05 * scale;
        originY = copy.bottom - sec.top + 0.16 * scale;
      }

      const rawVecs = RIBBON_CURVE_SAMPLES.map(
        ([nx, ny]) => new THREE.Vector3(originX + nx * scale, originY - ny * scale, 0)
      );
      const curve = new THREE.CatmullRomCurve3(rawVecs, false, "centripetal", 0.5);
      const SAMPLE_COUNT = 420;
      const sampled = curve.getSpacedPoints(SAMPLE_COUNT - 1);
      const count = sampled.length;

      // Bold graphic stroke on desktop (matching Lusion); sleeker translucent stroke on mobile/tablet
      // where copy runs full-width so typography stays 100% crisp and legible.
      const diag = Math.hypot(vw, vh);
      const radiusFactor = fit(vw, 540, 1920, 1.85, 1.0);
      const width = hasThumb
        ? clamp(0.008 * radiusFactor * diag * 2.0, 20, 42)
        : clamp(vw * 0.035, 13, 22);
      const ribbonOpacity = hasThumb ? 1.0 : 0.28;
      ribbonMaterial.uniforms.uOpacity.value = ribbonOpacity;
      tipMaterial.uniforms.uOpacity.value = ribbonOpacity;
      const halfW = width * 0.5;

      const positions = new Float32Array(count * 2 * 3);
      const ratios = new Float32Array(count * 2);
      const sides = new Float32Array(count * 2);
      const vertAos = new Float32Array(count * 2);
      const sampleAos = new Float32Array(count);
      const indices = new Uint16Array((count - 1) * 6);
      const points = new Float32Array(count * 2);

      const srcLen = RIBBON_CURVE_SAMPLES.length - 1;
      for (let i = 0; i < count; i++) {
        const p = sampled[i];
        const prev = sampled[Math.max(0, i - 1)];
        const next = sampled[Math.min(count - 1, i + 1)];
        let tx = next.x - prev.x;
        let ty = next.y - prev.y;
        const len = Math.hypot(tx, ty) || 1;
        tx /= len;
        ty /= len;
        const nx = -ty;
        const ny = tx;

        const r = i / (count - 1);
        const fSrc = r * srcLen;
        const s0 = Math.floor(fSrc);
        const s1 = Math.min(srcLen, s0 + 1);
        const ao =
          RIBBON_CURVE_SAMPLES[s0][2] +
          (RIBBON_CURVE_SAMPLES[s1][2] - RIBBON_CURVE_SAMPLES[s0][2]) * (fSrc - s0);

        const v0 = i * 2;
        positions.set(
          [p.x - nx * halfW, p.y - ny * halfW, 0, p.x + nx * halfW, p.y + ny * halfW, 0],
          v0 * 3
        );
        ratios[v0] = ratios[v0 + 1] = r;
        sides[v0] = 0;
        sides[v0 + 1] = 1;
        vertAos[v0] = vertAos[v0 + 1] = ao;
        sampleAos[i] = ao;
        points[i * 2] = p.x;
        points[i * 2 + 1] = p.y;
        if (i < count - 1) {
          indices.set([v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2], i * 6);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geo.setAttribute("aLineRatio", new THREE.BufferAttribute(ratios, 1));
      geo.setAttribute("aSide", new THREE.BufferAttribute(sides, 1));
      geo.setAttribute("aAo", new THREE.BufferAttribute(vertAos, 1));
      geo.setIndex(new THREE.BufferAttribute(indices, 1));

      if (ribbon.mesh) {
        ribbon.mesh.geometry.dispose();
        ribbon.mesh.geometry = geo;
      } else {
        ribbon.mesh = new THREE.Mesh(geo, ribbonMaterial);
        ribbon.mesh.frustumCulled = false;
        ribbon.mesh.renderOrder = 1;
        ribbonGroup.add(ribbon.mesh);
      }

      // Lusion scrollToRatioFactors: starts drawing as #approach enters from the lower half
      // and completes cleanly as the right tail reaches the pinned reel stage.
      ribbon.points = points;
      ribbon.aos = sampleAos;
      ribbon.count = count;
      ribbon.width = width;
      ribbon.sectionDocTop = sec.top;
      ribbon.scrollStart = sec.top - vh * 0.56;
      ribbon.scrollSpan = Math.max(vh * 1.15, sec.height * 1.12);
      tipMesh.scale.set(width, width, 1);
    };

    const measure = () => {
      const nextW = viewportRef.current.w;
      const nextH = viewportRef.current.h;
      if (nextW !== vw || nextH !== vh) resizePending = true;
      vw = nextW;
      vh = nextH;

      const portal = docRect(document.getElementById("portal"));
      if (portal) {
        sections.portalTop = portal.top;
        sections.portalBottom = portal.bottom;
      }
      const exp = docRect(document.getElementById("experience"));
      if (exp) {
        sections.darkTop = exp.top;
        sections.darkBottom = exp.bottom;
      }
      const contact = docRect(document.getElementById("contact"));
      if (contact) sections.contactTop = contact.top;

      const thumbEl = document.getElementById("reel-thumb");
      const thumb = docRect(thumbEl);
      const track = docRect(document.getElementById("reel-track"));
      const frameEl = document.getElementById("reel-frame");
      const frame = frameEl?.getBoundingClientRect();
      reelLayout.ready = Boolean(track && frame && frame.height > 10);
      reelLayout.thumb = thumb && thumb.width > 10 ? thumb : null;
      if (track && frame) {
        reelLayout.trackTop = track.top;
        reelLayout.trackH = track.height;
        reelLayout.frameLeft = frame.left;
        reelLayout.frameW = frame.width;
        reelLayout.frameH = frame.height;
      }

      buildRibbon();
      syncFeaturedCards();
      needsRender = true;
    };

    let needsRender = true;
    const offLayout = addLayoutListener(measure);

    const applyResize = () => {
      resizePending = false;
      renderer.setPixelRatio(dprCap());
      renderer.setSize(vw, vh, false);
      sharedResolution.set(renderer.domElement.width, renderer.domElement.height);
      camera.aspect = vw / Math.max(1, vh);
      camera.updateProjectionMatrix();
      flatCamera.left = 0;
      flatCamera.right = vw;
      flatCamera.top = 0;
      flatCamera.bottom = vh;
      flatCamera.updateProjectionMatrix();
    };

    // ------------------------------------------------------------------
    // Reel: two resting states, spring-timed flight between them
    // ------------------------------------------------------------------
    const frameEl = () => document.getElementById("reel-frame");
    let slideIndex = 0;
    let slideTimer = 0;
    let fading = false;
    let fadeT = 0;
    let hoverValue = 0;
    let lastSlideAttr = -1;
    let lastLanded: boolean | null = null;
    let reelGlActive = false;
    let reelTarget = -1;
    let reelPos = 0;
    let reelVel = 0;

    const publishSlide = (idx: number) => {
      if (idx === lastSlideAttr) return;
      lastSlideAttr = idx;
      const frame = frameEl();
      if (frame) frame.dataset.slide = String(idx);
      window.dispatchEvent(new CustomEvent(REEL_SLIDE_EVENT, { detail: idx }));
    };

    const updateReel = (t: number, dt: number, y: number) => {
      const L = reelLayout;
      if (!L.ready || !reelReady) {
        reelMesh.visible = false;
        return;
      }
      if (!reelGlActive) {
        reelGlActive = true;
        root.classList.add("reel-gl");
      }

      const stickyTop = (vh - L.frameH) * 0.5;
      const frameTop = Math.min(Math.max(L.trackTop - y, stickyTop), L.trackTop + L.trackH - L.frameH - y);
      const frameLeft = L.frameLeft;
      const frameW = L.frameW;
      const frameH = L.frameH;

      const canMorph = vw > 812 && !reduced && Boolean(L.thumb);
      let target = 1;
      if (canMorph && L.thumb) {
        const thumbCenter = L.thumb.top - y + L.thumb.height * 0.5;
        const startOffset = thumbCenter - vh * 0.5;
        const endOffset = L.trackTop - y - stickyTop;
        const span = endOffset - startOffset;
        const scrub = span > 1 ? clamp(-startOffset / span, 0, 1) : 1;
        if (reelTarget < 0) target = scrub > (REEL_GO + REEL_BACK) / 2 ? 1 : 0;
        else if (reelTarget === 0) target = scrub > REEL_GO ? 1 : 0;
        else target = scrub < REEL_BACK ? 0 : 1;
      }
      if (reelTarget < 0) {
        reelPos = target;
        reelVel = 0;
      }
      reelTarget = target;

      const x0 = reelPos - reelTarget;
      if (Math.abs(x0) > 0.0004 || Math.abs(reelVel) > 0.0004) {
        const e = Math.exp(-REEL_OMEGA * dt);
        const tmp = (reelVel + REEL_OMEGA * x0) * dt;
        reelVel = (reelVel - REEL_OMEGA * tmp) * e;
        reelPos = reelTarget + (x0 + tmp) * e;
      } else {
        reelPos = reelTarget;
        reelVel = 0;
      }

      const th = L.thumb;
      const fromTop = th ? th.top - y : frameTop;
      const minTop = Math.min(fromTop, frameTop);
      const maxBottom = Math.max(fromTop + (th ? th.height : frameH), frameTop + frameH);
      const visible = maxBottom > -160 && minTop < vh + 160;
      reelMesh.visible = visible;

      const landed = reelTarget === 1 && reelPos >= 0.985;
      if (landed !== lastLanded) {
        lastLanded = landed;
        frameEl()?.classList.toggle("is-landed", landed);
      }
      if (!visible) return;

      const u = reelMaterial.uniforms;
      u.uShowRatio.value = reelPos;
      u.uVelocity.value = reelVel;
      if (th) {
        u.uFromCenter.value.set(th.left + th.width / 2, th.top - y + th.height / 2);
        u.uFromSize.value.set(th.width, th.height);
      } else {
        u.uFromCenter.value.set(frameLeft + frameW / 2, frameTop + frameH / 2);
        u.uFromSize.value.set(frameW, frameH);
      }
      u.uToCenter.value.set(frameLeft + frameW / 2, frameTop + frameH / 2);
      u.uToSize.value.set(frameW, frameH);
      u.uRadius.value = clamp(vw * 0.015, 14, 24);
      u.uTime.value = t;

      const p = pointerRef.current;
      const inside =
        landed &&
        p.active &&
        p.tx >= frameLeft &&
        p.tx <= frameLeft + frameW &&
        p.ty >= frameTop &&
        p.ty <= frameTop + frameH;
      hoverValue += ((inside ? 1 : 0) - hoverValue) * Math.min(1, dt * 4);
      u.uHover.value = reduced ? 0 : hoverValue;
      if (inside) {
        u.uPointer.value.set((p.tx - frameLeft) / frameW, 1 - (p.ty - frameTop) / frameH);
      }

      if (landed) {
        if (!fading) {
          slideTimer += dt;
          const next = (slideIndex + 1) % REEL_SLIDES.length;
          if (slideTimer > SLIDE_HOLD && slideTextures[next]) {
            u.uTexB.value = slideTextures[next]!;
            u.uAspectB.value = slideAspects[next];
            fading = true;
            fadeT = 0;
            publishSlide(next);
          }
        } else {
          fadeT += dt / SLIDE_FADE;
          u.uMix.value = fadeT < 1 ? 0.5 - 0.5 * Math.cos(Math.PI * fadeT) : 1;
          if (fadeT >= 1) {
            slideIndex = (slideIndex + 1) % REEL_SLIDES.length;
            u.uTexA.value = slideTextures[slideIndex]!;
            u.uAspectA.value = slideAspects[slideIndex];
            u.uMix.value = 0;
            fading = false;
            slideTimer = 0;
          }
        }
      } else if (reelTarget === 0 && reelPos < 0.5 && (slideIndex !== 0 || fading)) {
        slideIndex = 0;
        slideTimer = 0;
        fading = false;
        u.uTexA.value = slideTextures[0] ?? blank;
        u.uAspectA.value = slideAspects[0];
        u.uMix.value = 0;
        publishSlide(0);
      }
    };

    // ------------------------------------------------------------------
    // Featured Work WebGL Cards update (exact Lusion ProjectItem physics)
    // ------------------------------------------------------------------
    const thresholdIdx = (val: number) => {
      for (let i = 0; i < CARD_HOVER_THRESHOLDS.length; i++) {
        if (val < CARD_HOVER_THRESHOLDS[i]) return i;
      }
      return CARD_HOVER_THRESHOLDS.length;
    };

    let prevScrollY = scrollYRef.current;
    let easedScrollStrength = 0;

    const updateFeaturedCards = (t: number, dt: number, y: number): boolean => {
      const scrollDelta = Math.abs(y - prevScrollY) / Math.max(dt, 1 / 240);
      prevScrollY = y;
      const targetStrength = clamp(scrollDelta * 0.00014, 0, 0.3);
      easedScrollStrength += (targetStrength - easedScrollStrength) * (1 - Math.exp(-dt * 9));

      const p = pointerRef.current;
      const isDesktop = vw > 812;
      const cardRadius = clamp(vw * 0.013, 14, 20);
      let anyVisible = false;

      cardEntries.forEach((card) => {
        if (!card.hasTexture) {
          card.mesh.visible = false;
          return;
        }
        const screenTop = card.top - y;
        const screenBottom = screenTop + card.height;
        const inActiveBand = screenBottom > -vh * 0.15 && screenTop < vh * 1.15;

        if (!inActiveBand) {
          card.mesh.visible = false;
          // Reset entrance cleanly once well off screen (Lusion behavior)
          if (!reduced && (screenBottom < -vh * 0.35 || screenTop > vh * 1.35)) {
            card.showTime = 0;
            card.hoverRatio = 0;
            card.isHover = false;
            card.zoomMotion.reset(0);
            card.focusPosMotion.reset(0, 0, -1);
            card.shiftXY.set(0, 0);
            card.shiftXYTarget.set(0, 0);
          }
          return;
        }

        anyVisible = true;
        card.mesh.visible = true;

        const isHover =
          isDesktop &&
          !reduced &&
          p.active &&
          p.tx >= card.left &&
          p.tx <= card.left + card.width &&
          p.ty >= screenTop &&
          p.ty <= screenBottom;
        card.isHover = isHover;

        const prevHover = card.hoverRatio;
        card.hoverRatio = clamp(card.hoverRatio + (isHover ? 1 : -1) * dt * 1.35, 0, 1);

        // Lusion kinetic focus micro-pulse on hover entry
        if (prevHover < card.hoverRatio) {
          const prevBand = thresholdIdx(prevHover);
          const nextBand = thresholdIdx(card.hoverRatio);
          if (nextBand !== prevBand) {
            const ang = (card.index * 2.17 + nextBand * 1.9 + t * 7.3) % (Math.PI * 2);
            const amp = fit(card.hoverRatio, 0, 0.6, 1, 0);
            card.shiftXYTarget.set(Math.cos(ang) * amp, Math.sin(ang) * amp);
            if (nextBand === CARD_HOVER_THRESHOLDS.length) {
              card.shiftXYTarget.multiplyScalar(0.45);
            }
          }
        } else {
          card.shiftXYTarget.multiplyScalar(0.92);
        }
        card.shiftXY.lerp(card.shiftXYTarget, Math.min(1, dt * 12));

        // SecondOrderDynamics 3D focus tracking + damped entry oscillation
        let tx = 0;
        let ty = 0;
        let tz = -1;
        if (isHover) {
          const jolt = card.hoverRatio > 0 ? fit(card.hoverRatio, 0, 0.3, 1, 0) * card.height * 0.65 : 0;
          tx = ((p.tx - card.left - card.width * 0.5 + Math.cos(t * 20) * jolt) / card.width) * -card.height;
          ty = ((p.ty - screenTop - card.height * 0.5 - Math.sin(t * 30) * jolt) / card.height) * card.height;
          tz = 0.5;
        }
        card.focusPosMotion.update(dt, tx, ty, tz);
        const zoomVal = card.zoomMotion.update(dt, isHover ? 1 : 0);

        // Entrance timing (Lusion: 1.5s mask/zoom + 2.0s lateral swing & rotation)
        if (reduced) {
          card.showTime = 2;
        } else if (screenTop < vh * 0.96) {
          card.showTime = Math.min(2.2, card.showTime + dt);
        }

        const showRatio = reduced ? 1 : fit(card.showTime, 0, 1.45, 0, 1, easeExpoOut);
        const settleRatio = reduced ? 1 : fit(card.showTime, 0, 1.95, 0, 1, easeExpoOut);
        const sideSign = isDesktop ? (card.index % 2) - 0.5 : 0; // -0.5 left, +0.5 right
        const offsetX = (1 - settleRatio) * sideSign * -vw * 0.1;
        const rotZ = (1 - settleRatio) * sideSign * 0.1;

        const u = card.mesh.material.uniforms;
        u.uCenter.value.set(card.left + card.width * 0.5, screenTop + card.height * 0.5);
        u.uOffset.value.set(offsetX, 0);
        u.uRotation.value = rotZ;
        u.uShowRatio.value = showRatio;
        u.uZoomRatio.value = clamp(zoomVal, -0.15, 1.35);
        u.uFocusPos.value.set(
          card.focusPosMotion.x.value,
          card.focusPosMotion.y.value,
          card.focusPosMotion.z.value
        );
        u.uShiftXY.value.copy(card.shiftXY);
        u.uRippleStrength.value = reduced ? 0 : Math.min(0.14, easedScrollStrength * 0.5);
        u.uRadius.value = cardRadius;
        u.uHover.value = card.hoverRatio;
      });

      return anyVisible;
    };

    // ------------------------------------------------------------------
    // Frame (writes only)
    // ------------------------------------------------------------------
    const startTime = performance.now();
    let ribbonShown = -1;
    let canvasDirty = true;

    const render = (now: number, dt: number) => {
      if (resizePending) applyResize();
      const t = (now - startTime) * 0.001;
      const scrollY = scrollYRef.current;
      const isDocDark = root.classList.contains("dark");
      const pointer = pointerRef.current;

      // ---- Ribbon (exact Lusion sweeping path + quadInOut scroll curve) ----
      let ribbonVisible = false;
      if (ribbon.mesh && ribbon.count > 1) {
        const linear = saturate((scrollY - ribbon.scrollStart) / ribbon.scrollSpan);
        const target = reduced ? 1 : easeQuadInOut(linear);
        if (ribbonShown < 0 || reduced) ribbonShown = target;
        else {
          ribbonShown += (target - ribbonShown) * (1 - Math.exp(-dt * 7.5));
          if (Math.abs(target - ribbonShown) < 0.00005) ribbonShown = target;
        }
        const showRatio = ribbonShown;
        const groupY = ribbon.sectionDocTop - scrollY;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < ribbon.count; i += 8) {
          const py = ribbon.points[i * 2 + 1];
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
        ribbonVisible = showRatio > 0.0005 && groupY + maxY > -220 && groupY + minY < vh + 220;
        ribbonGroup.visible = ribbonVisible;
        if (ribbonVisible) {
          ribbonGroup.position.set(0, groupY, 0);
          ribbonMaterial.uniforms.uShowRatio.value = showRatio;
          const showTip = showRatio > 0.002 && showRatio < 0.999;
          tipMesh.visible = showTip;
          if (showTip) {
            const fIdx = showRatio * (ribbon.count - 1);
            const i0 = Math.floor(fIdx);
            const i1 = Math.min(ribbon.count - 1, i0 + 1);
            const k = fIdx - i0;
            const pts = ribbon.points;
            tipMesh.position.set(
              pts[i0 * 2] + (pts[i1 * 2] - pts[i0 * 2]) * k,
              pts[i0 * 2 + 1] + (pts[i1 * 2 + 1] - pts[i0 * 2 + 1]) * k,
              0.05
            );
            const sampleAo = ribbon.aos[i0] + (ribbon.aos[i1] - ribbon.aos[i0]) * k;
            const ao = 0.86 + 0.14 * sampleAo;
            const aoRatio = clamp((showRatio - (RIBBON_AO_THRESHOLD - 0.02)) / 0.04, 0, 1);
            tipMaterial.uniforms.uTipRatio.value = showRatio;
            tipMaterial.uniforms.uTipAo.value = Math.min(1, ao + 1 - aoRatio);
          }
        }
      }

      // ---- Reel ----
      updateReel(t, dt, scrollY);

      // ---- Featured Work Cards ----
      const cardsVisible = updateFeaturedCards(t, dt, scrollY);

      // ---- Portal rings + ember particles ----
      const viewCenter = scrollY + vh * 0.5;
      const portalRange = Math.max(1, sections.portalBottom - sections.portalTop - vh);
      const portalProgress = clamp((scrollY - sections.portalTop) / portalRange, 0, 1);
      const inPortal =
        sections.portalBottom > 0 &&
        scrollY > sections.portalTop - vh * 0.65 &&
        scrollY < sections.portalBottom + vh * 0.25;
      const portalEnvelope = inPortal ? Math.sin(portalProgress * Math.PI) : 0;
      const inDarkBand =
        isDocDark ||
        (viewCenter > sections.portalTop + portalRange * 0.55 && viewCenter < sections.darkBottom - vh * 0.12);

      const mx = pointer.active ? (pointer.x / Math.max(1, vw)) * 2 - 1 : 0;
      const my = pointer.active ? -((pointer.y / Math.max(1, vh)) * 2 - 1) : 0;

      portalGroup.visible = portalEnvelope > 0.02;
      if (portalGroup.visible) {
        portalGroup.rotation.x = my * 0.14;
        portalGroup.rotation.y = -mx * 0.14;
        const travel = portalProgress * 32;
        const span = RING_COUNT * 2.2;
        for (let i = 0; i < RING_COUNT; i++) {
          const ring = portalRings[i];
          let z = (-i * 2.2 + travel) % span;
          if (z > 6) z -= span;
          if (z < -span + 6) z += span;
          ring.position.z = z;
          ring.rotation.z = i * 0.28 + portalProgress * 3.2 + t * 0.18;
          const depthFade = clamp((z + span * 0.85) / (span * 0.7), 0, 1);
          const nearFade = z > 3 ? Math.max(0, 1 - (z - 3) / 4) : 1;
          ring.material.opacity = portalEnvelope * depthFade * nearFade * 0.65;
        }
      }

      const targetParticles =
        portalEnvelope > 0.1 ? portalEnvelope * 0.88 : inDarkBand ? 0.52 : 0;
      particleMat.opacity += (targetParticles - particleMat.opacity) * 0.08;
      if (particleMat.opacity < 0.004) particleMat.opacity = 0;
      particles.visible = particleMat.opacity > 0.01;
      if (particles.visible) {
        particles.rotation.y = t * 0.035 + mx * 0.08;
        particles.rotation.x = my * 0.06;
        particles.position.z = portalEnvelope * 4.5;
      }

      // ---- Draw (always transparent clear so z-index 1 fluid & z-index 0 backdrops stay crisp) ----
      const anything =
        ribbonVisible || reelMesh.visible || cardsVisible || portalGroup.visible || particles.visible;
      if (!anything) {
        if (canvasDirty || needsRender) {
          renderer.setClearColor(0x000000, 0);
          renderer.clear();
          canvasDirty = false;
          needsRender = false;
        }
        return;
      }
      canvasDirty = true;
      needsRender = false;

      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      if (portalGroup.visible || particles.visible) renderer.render(scene, camera);
      if (ribbonVisible || reelMesh.visible || cardsVisible) renderer.render(flatScene, flatCamera);
    };

    const offFrame = addFrameListener(render);

    return () => {
      offFrame();
      offLayout();
      root.classList.remove("webgl-ready", "reel-gl");
      ribbon.mesh?.geometry.dispose();
      ribbonMaterial.dispose();
      tipMesh.geometry.dispose();
      tipMaterial.dispose();
      reelMesh.geometry.dispose();
      reelMaterial.dispose();
      slideTextures.forEach((tex) => tex?.dispose());
      cardEntries.forEach((entry) => {
        entry.mesh.material.dispose();
        delete entry.el.dataset.glReady;
      });
      cardEntries.clear();
      cardTexCache.forEach(({ tex }) => tex.dispose());
      cardTexCache.clear();
      sharedCardGeo.dispose();
      blank.dispose();
      ringBaseGeo.dispose();
      portalRings.forEach((r) => r.material.dispose());
      particleGeo.dispose();
      particleMat.dispose();
      renderer.dispose();
    };
  }, [addFrameListener, addLayoutListener, pointerRef, scrollYRef, viewportRef]);

  return <canvas ref={canvasRef} aria-hidden="true" className="lusion-webgl-stage" />;
};
