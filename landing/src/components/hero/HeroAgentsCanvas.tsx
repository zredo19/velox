import { useEffect, useRef } from "react";
import * as THREE from "three";
import { useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { prefersReducedMotion } from "@/lib/motion";
import { AgentsHeroScene } from "@/engine/webgl/AgentsHeroScene";

const CAMERA_FOV = 42;
const CAMERA_Z = 10;
const MAX_DPR = 1.75;

type PulseFn = () => void;
let pulseHandler: PulseFn | null = null;

/** Lets the DOM hero window (click / Enter) kick the 3D agents. */
export function triggerHeroPulse() {
  pulseHandler?.();
}

interface HeroAgentsCanvasProps {
  /** DOM window the 3D agents are composited into (rounded rect, pixel-aligned). */
  anchorId: string;
  /** Section used to measure the hero scroll-out progress. */
  sectionId: string;
  onFallback?: () => void;
}

/**
 * Dedicated fixed WebGL layer for the hero agents. It sits at z-index 0 so the
 * rounded lavender panel of the next section slides over it (portfolio hand-off),
 * while the fluid cursor (z 1) and the ribbon/reel stage (z 2) stay above.
 * Driven by the shared Lenis frame loop: no extra requestAnimationFrame.
 */
export function HeroAgentsCanvas({ anchorId, sectionId, onFallback }: HeroAgentsCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { addFrameListener, addLayoutListener, pointerRef, scrollYRef, scrollVelocityRef, viewportRef } =
    useMotionEngine();
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let renderer: THREE.WebGLRenderer;
    let scene: AgentsHeroScene;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
        premultipliedAlpha: true,
      });
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = false;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.04;
      scene = new AgentsHeroScene(renderer);
    } catch {
      onFallbackRef.current?.();
      return;
    }

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 16 / 9, 0.1, 100);
    camera.position.set(0, 0, CAMERA_Z);
    camera.lookAt(0, 0, 0);

    const reduced = prefersReducedMotion();
    let vw = 1;
    let vh = 1;
    let dpr = 1;
    let frustumW = 12;
    let frustumH = 7;
    let heroH = 900;
    let heroDocTop = 0;
    let time = 0;
    let wasActive = true;

    const resize = () => {
      vw = Math.max(1, viewportRef.current.w || window.innerWidth);
      vh = Math.max(1, viewportRef.current.h || window.innerHeight);
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      renderer.setPixelRatio(dpr);
      renderer.setSize(vw, vh, false);
      camera.aspect = vw / vh;
      camera.updateProjectionMatrix();
      frustumH = 2 * Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV) * 0.5) * CAMERA_Z;
      frustumW = frustumH * camera.aspect;
      const section = document.getElementById(sectionId);
      if (section) {
        const r = section.getBoundingClientRect();
        heroH = r.height;
        heroDocTop = r.top + window.scrollY;
      }
    };

    document.documentElement.classList.add("vx-agents-ready");
    const anchor = document.getElementById(anchorId);
    scene.setAnchor(anchor);
    pulseHandler = () => scene.triggerPulse();

    const onLost = (e: Event) => {
      e.preventDefault();
      document.documentElement.classList.remove("vx-agents-ready");
      onFallbackRef.current?.();
    };
    canvas.addEventListener("webglcontextlost", onLost, false);

    const offLayout = addLayoutListener(resize);
    resize();

    const offFrame = addFrameListener((_now, dt) => {
      const step = Math.min(0.05, Math.max(0.001, dt));
      time += step;
      const y = scrollYRef.current;
      const top = heroDocTop - y;
      const active = top + heroH > -40 && top < vh + 40;
      if (!active) {
        if (wasActive) {
          renderer.setRenderTarget(null);
          renderer.clear();
          wasActive = false;
        }
        return;
      }
      wasActive = true;
      const p = pointerRef.current;
      const heroEnterProgress = Math.min(1, Math.max(0, (vh - top) / (vh + heroH)));

      const drawn = scene.updateAndRender({
        renderer,
        dt: step,
        time,
        viewportW: vw,
        viewportH: vh,
        frustumW,
        frustumH,
        dpr,
        pointerClientX: p.tx,
        pointerClientY: p.ty,
        pointerActive: p.active,
        heroEnterProgress,
        scrollY: y,
        scrollVelocity: scrollVelocityRef.current * 60,
        audioAmp: 0,
        reducedMotion: reduced,
      });

      renderer.setRenderTarget(null);
      renderer.clear();
      if (drawn) renderer.render(scene.compositeScene, camera);
    });

    return () => {
      offLayout();
      offFrame();
      pulseHandler = null;
      document.documentElement.classList.remove("vx-agents-ready");
      canvas.removeEventListener("webglcontextlost", onLost, false);
      scene.dispose();
      renderer.dispose();
    };
  }, [addFrameListener, addLayoutListener, anchorId, pointerRef, scrollVelocityRef, scrollYRef, sectionId, viewportRef]);

  return <canvas ref={canvasRef} className="vx-hero-canvas" aria-hidden="true" />;
}
