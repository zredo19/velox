
import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useCallback,
} from "react";
import Lenis from "lenis";
import { prefersReducedMotion } from "@/lib/motion";

export interface PointerState {
  x: number;
  y: number;
  tx: number;
  ty: number;
  vx: number;
  vy: number;
  active: boolean;
}

/** Called once per animation frame, AFTER Lenis has applied the scroll position. */
export type FrameListener = (time: number, dt: number) => void;
/** Measures layout (reads only). Runs at the start of a frame, before any writes. */
export type LayoutListener = () => void;

interface MotionEngineContextValue {
  /** Scroll offset sampled once at the start of the frame (never read window.scrollY in a frame listener). */
  scrollYRef: React.MutableRefObject<number>;
  scrollProgressRef: React.MutableRefObject<number>;
  scrollVelocityRef: React.MutableRefObject<number>;
  /** Viewport size, refreshed in the layout phase. */
  viewportRef: React.MutableRefObject<{ w: number; h: number }>;
  pointerRef: React.MutableRefObject<PointerState>;
  scrollTo: (target: string | number, offset?: number) => void;
  /**
   * Shared frame loop. Frame listeners must only WRITE to the DOM: they read scroll
   * from scrollYRef and positions cached by a layout listener. Mixing reads and writes
   * across components forces the browser to recalculate layout several times a frame.
   */
  addFrameListener: (fn: FrameListener) => () => void;
  /** Re-run whenever the page may have moved: resize, content size change, fonts. */
  addLayoutListener: (fn: LayoutListener) => () => void;
  markLayoutDirty: () => void;
}

const MotionEngineContext = createContext<MotionEngineContextValue | null>(
  null
);

export function SmoothScrollProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const lenisRef = useRef<Lenis | null>(null);
  const listenersRef = useRef<Set<FrameListener>>(new Set());
  const layoutListenersRef = useRef<Set<LayoutListener>>(new Set());
  const layoutDirtyRef = useRef(true);
  const wakeRef = useRef<() => void>(() => {});
  const scrollYRef = useRef(0);
  const scrollProgressRef = useRef(0);
  const scrollVelocityRef = useRef(0);
  const viewportRef = useRef({ w: 1440, h: 900 });
  const pointerRef = useRef<PointerState>({
    x: -999,
    y: -999,
    tx: -999,
    ty: -999,
    vx: 0,
    vy: 0,
    active: false,
  });

  useEffect(() => {
    const reduced = prefersReducedMotion();
    const root = document.documentElement;

    const onPointerMove = (e: PointerEvent) => {
      const p = pointerRef.current;
      if (!p.active) {
        p.x = e.clientX;
        p.y = e.clientY;
      }
      p.vx = e.clientX - p.tx;
      p.vy = e.clientY - p.ty;
      p.tx = e.clientX;
      p.ty = e.clientY;
      p.active = true;
    };

    const onPointerLeave = () => {
      pointerRef.current.active = false;
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave, {
      passive: true,
    });

    // ---- read phase ------------------------------------------------------
    const markDirty = () => {
      layoutDirtyRef.current = true;
      wakeRef.current();
    };
    let docHeight = root.scrollHeight;
    const runLayout = () => {
      if (!layoutDirtyRef.current) return;
      layoutDirtyRef.current = false;
      viewportRef.current = { w: window.innerWidth, h: window.innerHeight };
      docHeight = root.scrollHeight;
      layoutListenersRef.current.forEach((fn) => fn());
    };
    const ro = new ResizeObserver(markDirty);
    ro.observe(document.body);
    window.addEventListener("resize", markDirty, { passive: true });
    document.fonts?.ready.then(markDirty).catch(() => {});
    window.addEventListener("load", markDirty);

    let lastTime = 0;
    const emitFrame = (time: number) => {
      const dt = lastTime ? Math.min(0.1, (time - lastTime) / 1000) : 1 / 60;
      lastTime = time;
      listenersRef.current.forEach((fn) => fn(time, dt));
    };

    const sampleScroll = () => {
      const y = window.scrollY;
      const max = Math.max(1, docHeight - viewportRef.current.h);
      scrollVelocityRef.current = y - scrollYRef.current;
      scrollYRef.current = y;
      scrollProgressRef.current = Math.min(1, Math.max(0, y / max));
    };

    if (reduced) {
      // No smoothing: render listeners only when something actually changes.
      let pending = 0;
      const request = () => {
        if (pending) return;
        pending = window.requestAnimationFrame((t) => {
          pending = 0;
          runLayout();
          sampleScroll();
          emitFrame(t);
        });
      };
      wakeRef.current = request;
      request();
      window.addEventListener("scroll", request, { passive: true });
      return () => {
        if (pending) window.cancelAnimationFrame(pending);
        ro.disconnect();
        window.removeEventListener("scroll", request);
        window.removeEventListener("resize", markDirty);
        window.removeEventListener("load", markDirty);
        window.removeEventListener("pointermove", onPointerMove);
        document.removeEventListener("pointerleave", onPointerLeave);
      };
    }

    const lenis = new Lenis({
      lerp: 0.085,
      smoothWheel: true,
      wheelMultiplier: 0.95,
      touchMultiplier: 1.5,
    });
    lenisRef.current = lenis;

    // Smoothly handle internal hash links (#projects, #experience, etc.)
    const onAnchorClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a[href^="#"]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href || href === "#") return;
      const el = document.querySelector(href) as HTMLElement | null;
      if (!el) return;
      e.preventDefault();
      lenis.scrollTo(el, { offset: -64, duration: 1.15 });
    };
    document.addEventListener("click", onAnchorClick);

    let rafId = 0;
    const raf = (time: number) => {
      // 1) reads: layout (only when something moved) + scroll offset
      runLayout();
      lenis.raf(time);
      sampleScroll();
      const p = pointerRef.current;
      if (p.active) {
        p.x += (p.tx - p.x) * 0.16;
        p.y += (p.ty - p.y) * 0.16;
        p.vx *= 0.85;
        p.vy *= 0.85;
      }
      // 2) writes: every scroll-linked visual, in the same painted frame
      emitFrame(time);
      rafId = window.requestAnimationFrame(raf);
    };
    rafId = window.requestAnimationFrame(raf);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", markDirty);
      window.removeEventListener("load", markDirty);
      document.removeEventListener("click", onAnchorClick);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, []);

  const scrollTo = useCallback((target: string | number, offset = -64) => {
    if (lenisRef.current) {
      if (typeof target === "number") {
        lenisRef.current.scrollTo(target, { duration: 1.1 });
      } else {
        const el = document.querySelector(target) as HTMLElement | null;
        if (el) {
          lenisRef.current.scrollTo(el, { offset, duration: 1.15 });
        }
      }
      return;
    }
    if (typeof target === "number") {
      window.scrollTo({ top: target, behavior: "smooth" });
    } else {
      const el = document.querySelector(target);
      el?.scrollIntoView({ behavior: "smooth" });
    }
  }, []);

  const addFrameListener = useCallback((fn: FrameListener) => {
    listenersRef.current.add(fn);
    wakeRef.current();
    return () => {
      listenersRef.current.delete(fn);
    };
  }, []);

  const markLayoutDirty = useCallback(() => {
    layoutDirtyRef.current = true;
    wakeRef.current();
  }, []);

  const addLayoutListener = useCallback((fn: LayoutListener) => {
    layoutListenersRef.current.add(fn);
    layoutDirtyRef.current = true;
    wakeRef.current();
    return () => {
      layoutListenersRef.current.delete(fn);
    };
  }, []);

  return (
    <MotionEngineContext.Provider
      value={{
        scrollYRef,
        scrollProgressRef,
        scrollVelocityRef,
        viewportRef,
        pointerRef,
        scrollTo,
        addFrameListener,
        addLayoutListener,
        markLayoutDirty,
      }}
    >
      {children}
    </MotionEngineContext.Provider>
  );
}

export function useMotionEngine() {
  const ctx = useContext(MotionEngineContext);
  if (!ctx) {
    throw new Error(
      "useMotionEngine must be used inside SmoothScrollProvider"
    );
  }
  return ctx;
}

/** Page-space (document) rectangle of an element, for layout listeners only. */
export function docRect(el: Element | null) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    left: r.left,
    top: r.top + window.scrollY,
    width: r.width,
    height: r.height,
    bottom: r.bottom + window.scrollY,
  };
}
