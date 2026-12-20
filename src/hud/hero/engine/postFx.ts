/**
 * Post-processing pipeline for the hero engine:
 * HDR HalfFloat scene targets -> UnrealBloomPass -> GPU auto-exposure (64x36 -> 16x9 -> 4x2 -> 1x1
 * with ~0.5 s adaptation clamped to [0.35, 1.15]) -> single final shader pass carrying transitions
 * (iris inversion, glitch cut, cross-zoom), ACES tone mapping, subtle chromatic aberration,
 * animated film grain, vignette, faint scanlines, and event punch exposure.
 */
import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { HeroTransitionKind } from "../types";

export const TRANSITION_CODE: Record<HeroTransitionKind, number> = {
  iris: 1,
  glitch: 2,
  zoom: 3,
};

export const AUTO_EXPOSURE_MIN = 0.35;
export const AUTO_EXPOSURE_MAX = 1.15;
export const AUTO_EXPOSURE_ADAPT_SEC = 0.5;
export const AUTO_EXPOSURE_KEY = 0.16;

export interface PostFxFrameParams {
  timeSec: number;
  exposure: number;
  chroma: number;
  transitionKind: HeroTransitionKind | null;
  transitionProgress: number;
  irisCenterX: number;
  irisCenterY: number;
}

const FULLSCREEN_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Samples the HDR buffer over a 4x4 sub-grid per pixel of the 64x36 luminance map.
const LUM_EXTRACT_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  uniform sampler2D tSrc;
  uniform vec2 uTexelStep;
  varying vec2 vUv;

  void main() {
    float acc = 0.0;
    for (int y = 0; y < 4; y++) {
      for (int x = 0; x < 4; x++) {
        vec2 off = (vec2(float(x), float(y)) - 1.5) * uTexelStep;
        vec3 c = clamp(texture2D(tSrc, clamp(vUv + off, 0.0, 1.0)).rgb, vec3(0.0), vec3(6.0));
        acc += dot(c, vec3(0.2126, 0.7152, 0.0722));
      }
    }
    float lum = acc / 16.0;
    gl_FragColor = vec4(lum, lum, lum, 1.0);
  }
`;

// Generic box downsample pass used for 64x36 -> 16x9 -> 4x2 -> 1x1.
const LUM_DOWNSAMPLE_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  uniform sampler2D tSrc;
  uniform vec2 uTexelStep;
  varying vec2 vUv;

  void main() {
    float acc = 0.0;
    acc += texture2D(tSrc, clamp(vUv + vec2(-1.5, -0.5) * uTexelStep, 0.0, 1.0)).r;
    acc += texture2D(tSrc, clamp(vUv + vec2(-0.5, -0.5) * uTexelStep, 0.0, 1.0)).r;
    acc += texture2D(tSrc, clamp(vUv + vec2( 0.5, -0.5) * uTexelStep, 0.0, 1.0)).r;
    acc += texture2D(tSrc, clamp(vUv + vec2( 1.5, -0.5) * uTexelStep, 0.0, 1.0)).r;
    acc += texture2D(tSrc, clamp(vUv + vec2(-1.5,  0.5) * uTexelStep, 0.0, 1.0)).r;
    acc += texture2D(tSrc, clamp(vUv + vec2(-0.5,  0.5) * uTexelStep, 0.0, 1.0)).r;
    acc += texture2D(tSrc, clamp(vUv + vec2( 0.5,  0.5) * uTexelStep, 0.0, 1.0)).r;
    acc += texture2D(tSrc, clamp(vUv + vec2( 1.5,  0.5) * uTexelStep, 0.0, 1.0)).r;
    float lum = acc / 8.0;
    gl_FragColor = vec4(lum, lum, lum, 1.0);
  }
`;

// Exponentially adapts a 1x1 exposure value toward clamp(key / lum, 0.35, 1.15) over ~0.5 s.
const LUM_ADAPT_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  uniform sampler2D tPrev;
  uniform sampler2D tLum;
  uniform float uDt;
  uniform float uFirstFrame;
  uniform float uKey;
  uniform float uMinExp;
  uniform float uMaxExp;
  uniform float uAdaptSec;

  void main() {
    float curLum = max(texture2D(tLum, vec2(0.5)).r, 0.001);
    float targetExp = clamp(uKey / max(curLum, 0.06), uMinExp, uMaxExp);
    float adapted = targetExp;
    if (uFirstFrame < 0.5) {
      float prevExp = clamp(texture2D(tPrev, vec2(0.5)).r, uMinExp, uMaxExp);
      float alpha = 1.0 - exp(-max(uDt, 0.0) / max(uAdaptSec, 0.05));
      adapted = mix(prevExp, targetExp, alpha);
    }
    adapted = clamp(adapted, uMinExp, uMaxExp);
    gl_FragColor = vec4(adapted, adapted, adapted, 1.0);
  }
`;

const FINAL_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform sampler2D tSceneA;
  uniform sampler2D tSceneB;
  uniform sampler2D tAutoExposure;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform int uTransitionKind;
  uniform float uTransitionProgress;
  uniform vec2 uIrisCenter;
  uniform float uExposure;
  uniform float uChroma;
  uniform float uGrain;
  uniform float uVignette;
  uniform float uScanlines;

  varying vec2 vUv;

  const float PI = 3.14159265359;
  const float IRIS_EXPAND_END = 0.45;
  const float IRIS_CUT = 0.56;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float easeInOutCubic(float t) {
    float x = clamp(t, 0.0, 1.0);
    return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) * 0.5;
  }

  float easeOutCubic(float t) {
    float x = clamp(t, 0.0, 1.0);
    return 1.0 - pow(1.0 - x, 3.0);
  }

  vec3 acesFilm(vec3 x) {
    float a = 2.51;
    float b = 0.03;
    float c = 2.43;
    float d = 0.59;
    float e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }

  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

  vec3 sampleWithChroma(sampler2D tex, vec2 uv, vec2 dir, float amt) {
    vec2 uvR = clamp(uv + dir * amt, 0.0, 1.0);
    vec2 uvG = clamp(uv, 0.0, 1.0);
    vec2 uvB = clamp(uv - dir * amt, 0.0, 1.0);
    float r = texture2D(tex, uvR).r;
    float g = texture2D(tex, uvG).g;
    float b = texture2D(tex, uvB).b;
    return vec3(r, g, b);
  }

  vec3 sampleZoomBlur(sampler2D tex, vec2 uv, vec2 center, float scale, float blurAmt, float chromaAmt) {
    vec2 rel = (uv - center) / max(scale, 0.05);
    vec2 stepDir = rel * blurAmt * 0.095;
    vec3 acc = vec3(0.0);
    float totalW = 0.0;
    for (int i = 0; i < 10; i++) {
      float f = float(i) / 9.0;
      float w = 1.0 - f * 0.55;
      vec2 suv = center + rel - stepDir * f;
      vec2 dir = normalize(suv - center + vec2(1e-5));
      acc += sampleWithChroma(tex, suv, dir, chromaAmt + f * blurAmt * 0.004) * w;
      totalW += w;
    }
    return acc / totalW;
  }

  vec3 toDisplay(vec3 hdr, float autoExp) {
    return linearToSrgb(acesFilm(max(hdr, vec3(0.0)) * autoExp * uExposure));
  }

  vec3 invertCrisp(vec3 disp) {
    vec3 inv = 1.0 - disp;
    vec3 tinted = inv * vec3(0.985, 0.982, 0.972);
    return mix(inv, smoothstep(0.0, 1.0, tinted), 0.16);
  }

  void main() {
    vec2 uv = vUv;
    vec2 centered = uv - vec2(0.5);
    float aspect = uResolution.x / max(uResolution.y, 1.0);
    vec2 radDir = normalize(centered + vec2(1e-5));
    float edgeDist = length(centered * vec2(aspect, 1.0));
    float baseChroma = uChroma * (0.35 + edgeDist * 1.15);
    float autoExp = clamp(texture2D(tAutoExposure, vec2(0.5)).r, 0.35, 1.15);

    vec3 disp = vec3(0.0);
    float invertMask = 0.0;
    float rimGlow = 0.0;

    if (uTransitionKind == 1) {
      // Signature iris transition: growing inverted magnifying lens with bright rim,
      // inverted hold beat (~120 ms), cut to scene B fading inverted -> normal with zoom-out.
      float p = clamp(uTransitionProgress, 0.0, 1.0);
      vec2 cAspect = uIrisCenter * vec2(aspect, 1.0);
      float d0 = length(cAspect - vec2(0.0, 0.0));
      float d1 = length(cAspect - vec2(aspect, 0.0));
      float d2 = length(cAspect - vec2(0.0, 1.0));
      float d3 = length(cAspect - vec2(aspect, 1.0));
      float maxR = max(max(d0, d1), max(d2, d3)) + 0.06;

      if (p < IRIS_CUT) {
        float dist = length((uv - uIrisCenter) * vec2(aspect, 1.0));
        float r = p < IRIS_EXPAND_END ? easeInOutCubic(p / IRIS_EXPAND_END) * maxR : maxR;
        float pxWidth = 1.6 / max(uResolution.y, 1.0);
        float inside = 1.0 - smoothstep(r - pxWidth, r + pxWidth, dist);

        float mag = 1.0 + 0.065 * inside;
        vec2 sampleUv = uIrisCenter + (uv - uIrisCenter) / mag;
        vec3 hdrA = sampleWithChroma(tSceneA, sampleUv, radDir, baseChroma + inside * 0.0005);
        vec3 normA = toDisplay(hdrA, autoExp);
        vec3 invA = invertCrisp(normA);
        disp = mix(normA, invA, inside);
        invertMask = inside;

        if (p < IRIS_EXPAND_END) {
          float ringDist = abs(dist - r);
          float thinRing = exp(-pow(ringDist / max(pxWidth * 1.15, 0.0012), 2.0));
          float softHalo = exp(-pow(ringDist / max(pxWidth * 6.5, 0.006), 2.0)) * 0.28;
          rimGlow = thinRing + softHalo;
        }
      } else {
        float k = easeOutCubic((p - IRIS_CUT) / (1.0 - IRIS_CUT));
        float zoom = mix(1.06, 1.0, k);
        vec2 uvB = vec2(0.5) + (uv - vec2(0.5)) / zoom;
        vec3 hdrB = sampleWithChroma(tSceneB, uvB, radDir, baseChroma + (1.0 - k) * 0.003);
        vec3 normB = toDisplay(hdrB, autoExp);
        vec3 invB = invertCrisp(normB);
        disp = mix(invB, normB, k);
        invertMask = 1.0 - k;
      }
    } else if (uTransitionKind == 2) {
      // Glitch cut: horizontal tears, block displacement, strong RGB split, hard cut at midpoint.
      float p = clamp(uTransitionProgress, 0.0, 1.0);
      float env = sin(p * PI);
      float tick = floor(uTime * 36.0 + p * 18.0);
      float bandY = floor(uv.y * 28.0);
      float bandNoise = hash12(vec2(bandY, tick));
      float tear = step(0.68 - env * 0.34, bandNoise) * (hash12(vec2(bandY + 9.1, tick)) - 0.5) * 0.14 * env;

      vec2 blockId = floor(uv * vec2(12.0, 18.0));
      float blockHit = step(0.84 - env * 0.28, hash12(blockId + vec2(tick, tick * 0.37)));
      float blockShift = blockHit * (hash12(blockId + vec2(3.7, tick)) - 0.5) * 0.08 * env;

      vec2 guv = vec2(fract(uv.x + tear + blockShift), uv.y);
      float useB = step(0.5, p);
      float peekSwap = step(0.76, hash12(vec2(bandY * 1.3, tick + 4.2))) * step(0.28, p) * step(p, 0.72);
      float showB = abs(useB - peekSwap);

      float split = baseChroma + env * 0.016 + abs(tear) * 0.12;
      vec2 hDir = vec2(1.0, 0.0);
      vec3 hdrA = sampleWithChroma(tSceneA, guv, hDir, split);
      vec3 hdrB = sampleWithChroma(tSceneB, guv, hDir, split);
      vec3 hdr = mix(hdrA, hdrB, showB);
      disp = toDisplay(hdr, autoExp);
      disp += vec3(0.18, 0.14, 0.2) * step(0.012, abs(tear)) * env;
    } else if (uTransitionKind == 3) {
      // Cross-zoom: radial blur zooming A in and B out with smooth blend.
      float p = clamp(uTransitionProgress, 0.0, 1.0);
      float mixT = easeInOutCubic(p);
      float blurEnv = sin(p * PI);
      float scaleA = mix(1.0, 1.72, mixT);
      float scaleB = mix(0.62, 1.0, mixT);
      vec3 hdrA = sampleZoomBlur(tSceneA, uv, vec2(0.5), scaleA, blurEnv, baseChroma);
      vec3 hdrB = sampleZoomBlur(tSceneB, uv, vec2(0.5), scaleB, blurEnv, baseChroma);
      disp = toDisplay(mix(hdrA, hdrB, mixT), autoExp);
    } else {
      vec3 hdr = sampleWithChroma(tSceneA, uv, radDir, baseChroma);
      disp = toDisplay(hdr, autoExp);
    }

    // Soft vignette (attenuated when inverted so iris frame remains bright and clean).
    float vig = 1.0 - smoothstep(0.45, 1.08, length(centered * vec2(1.08, 0.98))) * uVignette;
    disp *= mix(vig, mix(1.0, vig, 0.28), invertMask);

    // Pixel-aligned faint scanlines (no beat-frequency moire banding).
    float scan = sin(gl_FragCoord.y * PI) * 0.5 + 0.5;
    disp *= 1.0 - (1.0 - scan) * uScanlines * mix(1.0, 0.45, invertMask);

    // Animated film grain.
    float grainSeed = hash12(gl_FragCoord.xy + vec2(fract(uTime * 13.7) * 511.0, fract(uTime * 7.3) * 389.0));
    float grain = (grainSeed - 0.5) * uGrain * mix(1.0, 0.65, invertMask);
    disp += vec3(grain);

    // Razor-thin bright lens rim for the iris transition.
    disp += vec3(1.0, 0.98, 0.94) * rimGlow;

    gl_FragColor = vec4(clamp(disp, 0.0, 1.0), 1.0);
  }
`;

export interface PostFxPipeline {
  readonly rtSceneA: THREE.WebGLRenderTarget;
  readonly rtSceneB: THREE.WebGLRenderTarget;
  resize(width: number, height: number, dpr: number): void;
  render(
    renderer: THREE.WebGLRenderer,
    sceneA: THREE.Scene,
    cameraA: THREE.PerspectiveCamera,
    sceneB: THREE.Scene | null,
    cameraB: THREE.PerspectiveCamera | null,
    dtSec: number,
    params: PostFxFrameParams,
  ): void;
  dispose(): void;
}

function createHdrTarget(pxWidth: number, pxHeight: number, depthBuffer = true): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(pxWidth, pxHeight, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer,
    stencilBuffer: false,
  });
  rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
  rt.texture.generateMipmaps = false;
  return rt;
}

export function createPostFxPipeline(
  width: number,
  height: number,
  dpr: number,
): PostFxPipeline {
  const pxW = Math.max(1, Math.floor(width * dpr));
  const pxH = Math.max(1, Math.floor(height * dpr));

  const rtSceneA = createHdrTarget(pxW, pxH, true);
  const rtSceneB = createHdrTarget(pxW, pxH, true);

  // Auto-exposure luminance chain (no CPU readPixels stalls).
  const rtLum0 = createHdrTarget(64, 36, false);
  const rtLum1 = createHdrTarget(16, 9, false);
  const rtLum2 = createHdrTarget(4, 2, false);
  const rtLum3 = createHdrTarget(1, 1, false);
  let rtAdaptPrev = createHdrTarget(1, 1, false);
  let rtAdaptNext = createHdrTarget(1, 1, false);
  let isFirstFrame = true;

  const bloomPass = new UnrealBloomPass(new THREE.Vector2(pxW, pxH), 0.65, 0.45, 0.68);
  bloomPass.renderToScreen = false;

  const lumExtractMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tSrc: { value: rtSceneA.texture },
      uTexelStep: { value: new THREE.Vector2(1 / 256, 1 / 144) },
    },
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: LUM_EXTRACT_FRAGMENT_SHADER,
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
  });

  const lumDownsampleMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tSrc: { value: rtLum0.texture },
      uTexelStep: { value: new THREE.Vector2(1 / 64, 1 / 36) },
    },
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: LUM_DOWNSAMPLE_FRAGMENT_SHADER,
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
  });

  const lumAdaptMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tPrev: { value: rtAdaptPrev.texture },
      tLum: { value: rtLum3.texture },
      uDt: { value: 1 / 60 },
      uFirstFrame: { value: 1.0 },
      uKey: { value: AUTO_EXPOSURE_KEY },
      uMinExp: { value: AUTO_EXPOSURE_MIN },
      uMaxExp: { value: AUTO_EXPOSURE_MAX },
      uAdaptSec: { value: AUTO_EXPOSURE_ADAPT_SEC },
    },
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: LUM_ADAPT_FRAGMENT_SHADER,
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
  });

  const finalMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tSceneA: { value: rtSceneA.texture },
      tSceneB: { value: rtSceneB.texture },
      tAutoExposure: { value: rtAdaptPrev.texture },
      uResolution: { value: new THREE.Vector2(pxW, pxH) },
      uTime: { value: 0 },
      uTransitionKind: { value: 0 },
      uTransitionProgress: { value: 0 },
      uIrisCenter: { value: new THREE.Vector2(0.58, 0.46) },
      uExposure: { value: 1.0 },
      uChroma: { value: 0.001 },
      uGrain: { value: 0.018 },
      uVignette: { value: 0.34 },
      uScanlines: { value: 0.012 },
    },
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: FINAL_FRAGMENT_SHADER,
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
  });

  const fsQuad = new FullScreenQuad(finalMaterial);

  const resize = (nextW: number, nextH: number, nextDpr: number) => {
    const rw = Math.max(1, Math.floor(nextW * nextDpr));
    const rh = Math.max(1, Math.floor(nextH * nextDpr));
    rtSceneA.setSize(rw, rh);
    rtSceneB.setSize(rw, rh);
    bloomPass.setSize(rw, rh);
    (finalMaterial.uniforms.uResolution.value as THREE.Vector2).set(rw, rh);
  };

  const updateAutoExposure = (
    renderer: THREE.WebGLRenderer,
    sourceTarget: THREE.WebGLRenderTarget,
    dtSec: number,
  ) => {
    // Extract 64x36 linear luminance map from the active HDR buffer.
    lumExtractMaterial.uniforms.tSrc.value = sourceTarget.texture;
    (lumExtractMaterial.uniforms.uTexelStep.value as THREE.Vector2).set(
      1 / (64 * 4),
      1 / (36 * 4),
    );
    fsQuad.material = lumExtractMaterial;
    renderer.setRenderTarget(rtLum0);
    fsQuad.render(renderer);

    // Downsample 64x36 -> 16x9.
    fsQuad.material = lumDownsampleMaterial;
    lumDownsampleMaterial.uniforms.tSrc.value = rtLum0.texture;
    (lumDownsampleMaterial.uniforms.uTexelStep.value as THREE.Vector2).set(1 / 64, 1 / 36);
    renderer.setRenderTarget(rtLum1);
    fsQuad.render(renderer);

    // Downsample 16x9 -> 4x2.
    lumDownsampleMaterial.uniforms.tSrc.value = rtLum1.texture;
    (lumDownsampleMaterial.uniforms.uTexelStep.value as THREE.Vector2).set(1 / 16, 1 / 9);
    renderer.setRenderTarget(rtLum2);
    fsQuad.render(renderer);

    // Downsample 4x2 -> 1x1.
    lumDownsampleMaterial.uniforms.tSrc.value = rtLum2.texture;
    (lumDownsampleMaterial.uniforms.uTexelStep.value as THREE.Vector2).set(1 / 4, 1 / 2);
    renderer.setRenderTarget(rtLum3);
    fsQuad.render(renderer);

    // Adapt over ~0.5 s clamped to [0.35, 1.15].
    lumAdaptMaterial.uniforms.tPrev.value = rtAdaptPrev.texture;
    lumAdaptMaterial.uniforms.tLum.value = rtLum3.texture;
    lumAdaptMaterial.uniforms.uDt.value = dtSec;
    lumAdaptMaterial.uniforms.uFirstFrame.value = isFirstFrame ? 1.0 : 0.0;
    fsQuad.material = lumAdaptMaterial;
    renderer.setRenderTarget(rtAdaptNext);
    fsQuad.render(renderer);

    const swap = rtAdaptPrev;
    rtAdaptPrev = rtAdaptNext;
    rtAdaptNext = swap;
    isFirstFrame = false;
  };

  const render = (
    renderer: THREE.WebGLRenderer,
    sceneA: THREE.Scene,
    cameraA: THREE.PerspectiveCamera,
    sceneB: THREE.Scene | null,
    cameraB: THREE.PerspectiveCamera | null,
    dtSec: number,
    params: PostFxFrameParams,
  ) => {
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;

    // 1. Render outgoing/current scene into HDR target A.
    renderer.setRenderTarget(rtSceneA);
    renderer.clear(true, true, false);
    renderer.render(sceneA, cameraA);

    const transitioning = sceneB !== null && cameraB !== null && params.transitionKind !== null;
    if (transitioning) {
      renderer.setRenderTarget(rtSceneB);
      renderer.clear(true, true, false);
      renderer.render(sceneB, cameraB);

      if (params.transitionKind === "iris") {
        if (params.transitionProgress < 0.56) {
          bloomPass.render(renderer, rtSceneA, rtSceneA, dtSec, false);
        } else {
          bloomPass.render(renderer, rtSceneB, rtSceneB, dtSec, false);
        }
      } else {
        bloomPass.render(renderer, rtSceneA, rtSceneA, dtSec, false);
        bloomPass.render(renderer, rtSceneB, rtSceneB, dtSec, false);
      }
    } else {
      bloomPass.render(renderer, rtSceneA, rtSceneA, dtSec, false);
    }

    // 2. Gentle GPU auto-exposure measured on the currently dominant bloomed HDR target.
    const measureTarget =
      transitioning && params.transitionProgress >= 0.56 ? rtSceneB : rtSceneA;
    updateAutoExposure(renderer, measureTarget, dtSec);

    // 3. Final composite + ACES + optical post-FX pass to screen.
    const u = finalMaterial.uniforms;
    u.tSceneA.value = rtSceneA.texture;
    u.tSceneB.value = transitioning ? rtSceneB.texture : rtSceneA.texture;
    u.tAutoExposure.value = rtAdaptPrev.texture;
    u.uTime.value = params.timeSec;
    u.uTransitionKind.value =
      transitioning && params.transitionKind ? TRANSITION_CODE[params.transitionKind] : 0;
    u.uTransitionProgress.value = params.transitionProgress;
    (u.uIrisCenter.value as THREE.Vector2).set(params.irisCenterX, params.irisCenterY);
    u.uExposure.value = params.exposure;
    u.uChroma.value = params.chroma;

    fsQuad.material = finalMaterial;
    renderer.setRenderTarget(null);
    renderer.clear(true, false, false);
    fsQuad.render(renderer);

    renderer.autoClear = prevAutoClear;
  };

  const dispose = () => {
    rtSceneA.dispose();
    rtSceneB.dispose();
    rtLum0.dispose();
    rtLum1.dispose();
    rtLum2.dispose();
    rtLum3.dispose();
    rtAdaptPrev.dispose();
    rtAdaptNext.dispose();
    bloomPass.dispose();
    lumExtractMaterial.dispose();
    lumDownsampleMaterial.dispose();
    lumAdaptMaterial.dispose();
    finalMaterial.dispose();
    fsQuad.dispose();
  };

  return { rtSceneA, rtSceneB, resize, render, dispose };
}
