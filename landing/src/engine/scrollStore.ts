import Lenis from "lenis";
import type { ScrollSnapshot, SectionId, SectionRangeState, StagePolarity } from "./contracts";
import { clamp } from "./dynamics";

const SECTION_IDS: readonly SectionId[] = [
  "hero",
  "reel",
  "modules",
  "portal",
  "end",
  "footer",
  "scrollNav",
];

function emptySectionState(): SectionRangeState {
  return {
    enterProgress: 0,
    stickyProgress: 0,
    top: 0,
    height: 0,
    isInView: false,
  };
}

function createInitialSections(): Record<SectionId, SectionRangeState> {
  return {
    hero: emptySectionState(),
    reel: emptySectionState(),
    modules: emptySectionState(),
    portal: emptySectionState(),
    end: emptySectionState(),
    footer: emptySectionState(),
    scrollNav: emptySectionState(),
  };
}

class ScrollDomRange {
  el: HTMLElement | null = null;
  top = 0;
  height = 0;

  measure(currentScrollY: number): boolean {
    if (!this.el || !this.el.isConnected) {
      const changed = this.top !== 0 || this.height !== 0;
      this.top = 0;
      this.height = 0;
      return changed;
    }
    const rect = this.el.getBoundingClientRect();
    const nextTop = rect.top + currentScrollY;
    const nextHeight = rect.height;
    const changed = Math.abs(nextTop - this.top) > 0.25 || Math.abs(nextHeight - this.height) > 0.25;
    this.top = nextTop;
    this.height = nextHeight;
    return changed;
  }

  evaluate(scrollY: number, viewportHeight: number): SectionRangeState {
    if (!this.el || this.height <= 0) {
      return emptySectionState();
    }
    const vh = Math.max(1, viewportHeight);
    const enterDenom = this.height + vh;
    const enterProgress = enterDenom > 0 ? clamp((scrollY + vh - this.top) / enterDenom, 0, 1) : 0;
    const stickyDenom = this.height - vh;
    const stickyProgress =
      stickyDenom > 1
        ? clamp((scrollY - this.top) / stickyDenom, 0, 1)
        : scrollY >= this.top
          ? 1
          : 0;
    const isInView = scrollY + vh > this.top && scrollY < this.top + this.height;
    return {
      enterProgress,
      stickyProgress,
      top: this.top,
      height: this.height,
      isInView,
    };
  }
}

function isHexDark(hex: string): boolean {
  const cleaned = hex.trim().replace(/^#/, "");
  let r = 244;
  let g = 245;
  let b = 247;
  if (cleaned.length === 3) {
    r = parseInt(cleaned[0] + cleaned[0], 16);
    g = parseInt(cleaned[1] + cleaned[1], 16);
    b = parseInt(cleaned[2] + cleaned[2], 16);
  } else if (cleaned.length >= 6) {
    r = parseInt(cleaned.slice(0, 2), 16);
    g = parseInt(cleaned.slice(2, 4), 16);
    b = parseInt(cleaned.slice(4, 6), 16);
  }
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.45;
}

function parseExplicitPolarity(el: HTMLElement | null): StagePolarity | null {
  const raw = el?.dataset.polarity;
  if (raw === "light" || raw === "dark" || raw === "cobalt") return raw;
  return null;
}

type Subscriber = (snapshot: ScrollSnapshot) => void;

const ranges: Record<SectionId, ScrollDomRange> = {
  hero: new ScrollDomRange(),
  reel: new ScrollDomRange(),
  modules: new ScrollDomRange(),
  portal: new ScrollDomRange(),
  end: new ScrollDomRange(),
  footer: new ScrollDomRange(),
  scrollNav: new ScrollDomRange(),
};

const subscribers = new Set<Subscriber>();

let initCount = 0;
let lenis: Lenis | null = null;
let rafId = 0;
let resizeObserver: ResizeObserver | null = null;
let motionQuery: MediaQueryList | null = null;
let lastNativeScrollY = 0;
let lastFrameTime = 0;
let smoothedVelocity = 0;
let maxScroll = 0;
let viewportHeight = typeof window !== "undefined" ? window.innerHeight : 900;
let reducedMotion =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
let isPaused = false;
let dirty = true;
let appliedPolarity: StagePolarity | null = null;

let ambientBgHex: string | null = null;
let ambientIsDark: boolean | null = null;

let snapshot: ScrollSnapshot = {
  scrollY: 0,
  maxScroll: 0,
  progress: 0,
  velocity: 0,
  direction: 0,
  polarity: "light",
  reducedMotion,
  sections: createInitialSections(),
};

function readCurrentScrollY(): number {
  if (typeof window === "undefined") return 0;
  if (lenis && !reducedMotion) {
    return lenis.scroll;
  }
  return window.scrollY || document.documentElement.scrollTop || 0;
}

function applyAmbientStyles(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (ambientBgHex) {
    root.style.setProperty("--stage-ambient-bg", ambientBgHex);
    root.style.setProperty("--ambient-bg", ambientBgHex);
    root.classList.add("has-ambient-override");
  } else {
    root.style.removeProperty("--stage-ambient-bg");
    root.style.removeProperty("--ambient-bg");
    root.classList.remove("has-ambient-override");
  }
}

function applyPolarityClasses(polarity: StagePolarity): void {
  if (typeof document === "undefined" || appliedPolarity === polarity) return;
  appliedPolarity = polarity;
  const root = document.documentElement;
  root.classList.toggle("is-dark-stage", polarity === "dark");
  root.classList.toggle("is-cobalt-stage", polarity === "cobalt");
  root.dataset.stagePolarity = polarity;
}

function computePolarity(
  scrollY: number,
  vh: number,
  sections: Record<SectionId, SectionRangeState>,
): StagePolarity {
  if (ambientBgHex !== null && ambientIsDark !== null) {
    return ambientIsDark ? "dark" : "light";
  }

  const probe = scrollY + vh * 0.48;

  // Bottom next-page / cobalt scroll-nav takes priority when in active viewport band.
  const scrollNav = sections.scrollNav;
  if (scrollNav.height > 0 && probe >= scrollNav.top) {
    return parseExplicitPolarity(ranges.scrollNav.el) ?? "cobalt";
  }

  const footer = sections.footer;
  if (footer.height > 0 && probe >= footer.top && probe < footer.top + footer.height) {
    return parseExplicitPolarity(ranges.footer.el) ?? "light";
  }

  const end = sections.end;
  if (end.height > 0 && probe >= end.top && probe < end.top + end.height) {
    return parseExplicitPolarity(ranges.end.el) ?? "light";
  }

  // Portal tunnel stays dark through entry and flight, then opens to bright light near exit.
  const portal = sections.portal;
  if (portal.height > 0 && scrollY + vh * 0.45 >= portal.top && scrollY < portal.top + portal.height) {
    if (portal.stickyProgress >= 0.84) {
      return "light";
    }
    return parseExplicitPolarity(ranges.portal.el) ?? "dark";
  }

  for (const id of ["modules", "reel", "hero"] as const) {
    const s = sections[id];
    if (s.height > 0 && probe >= s.top && probe < s.top + s.height) {
      return parseExplicitPolarity(ranges[id].el) ?? "light";
    }
  }

  return "light";
}

function measureAll(): void {
  if (typeof window === "undefined") return;
  viewportHeight = Math.max(1, window.innerHeight);
  const docHeight = Math.max(
    document.documentElement.scrollHeight,
    document.body ? document.body.scrollHeight : 0,
  );
  const nextMax = Math.max(0, docHeight - viewportHeight);
  if (Math.abs(nextMax - maxScroll) > 0.5) {
    maxScroll = nextMax;
    dirty = true;
  }

  const nativeY = window.scrollY || document.documentElement.scrollTop || 0;
  for (const id of SECTION_IDS) {
    if (ranges[id].measure(nativeY)) {
      dirty = true;
    }
  }
  lenis?.resize();
}

function notifySubscribers(): void {
  for (const fn of subscribers) {
    fn(snapshot);
  }
}

function updateSnapshot(scrollY: number, velocity: number, force = false): void {
  const clampedY = maxScroll > 0 ? clamp(scrollY, 0, maxScroll) : Math.max(0, scrollY);
  const progress = maxScroll > 0 ? clamp(clampedY / maxScroll, 0, 1) : 0;
  const cleanVelocity = Math.abs(velocity) < 0.01 ? 0 : velocity;
  const direction: 1 | -1 | 0 =
    cleanVelocity > 0.05 ? 1 : cleanVelocity < -0.05 ? -1 : snapshot.direction;

  const scrollDelta = Math.abs(clampedY - snapshot.scrollY);
  const velDelta = Math.abs(cleanVelocity - snapshot.velocity);
  const maxDelta = Math.abs(maxScroll - snapshot.maxScroll);

  if (
    !force &&
    !dirty &&
    scrollDelta < 0.05 &&
    velDelta < 0.05 &&
    maxDelta < 0.5 &&
    reducedMotion === snapshot.reducedMotion
  ) {
    return;
  }

  const nextSections = createInitialSections();
  for (const id of SECTION_IDS) {
    nextSections[id] = ranges[id].evaluate(clampedY, viewportHeight);
  }

  const polarity = computePolarity(clampedY, viewportHeight, nextSections);
  applyPolarityClasses(polarity);

  snapshot = {
    scrollY: clampedY,
    maxScroll,
    progress,
    velocity: cleanVelocity,
    direction: cleanVelocity === 0 ? 0 : direction,
    polarity,
    reducedMotion,
    sections: nextSections,
  };
  dirty = false;
  notifySubscribers();
}

function setupLenis(): void {
  if (typeof window === "undefined") return;
  if (reducedMotion) {
    destroyLenis();
    return;
  }
  if (lenis) return;

  lenis = new Lenis({
    lerp: 0.1,
    orientation: "vertical",
    gestureOrientation: "vertical",
    smoothWheel: true,
    wheelMultiplier: 1.0,
    touchMultiplier: 1.35,
    autoRaf: false,
  });

  if (isPaused) {
    lenis.stop();
  }
}

function destroyLenis(): void {
  if (!lenis) return;
  lenis.destroy();
  lenis = null;
}

function onFrame(now: number): void {
  if (initCount <= 0) return;

  const dt = lastFrameTime > 0 ? Math.min(0.1, Math.max(0.001, (now - lastFrameTime) / 1000)) : 1 / 60;
  lastFrameTime = now;

  if (lenis && !reducedMotion) {
    lenis.raf(now);
    const y = lenis.scroll;
    // Lenis velocity is in px/frame-ish scaled units; blend smoothly for shaders.
    const rawVel = lenis.velocity;
    smoothedVelocity += (rawVel - smoothedVelocity) * (1 - Math.exp(-16 * dt));
    updateSnapshot(y, smoothedVelocity);
  } else {
    const y = window.scrollY || document.documentElement.scrollTop || 0;
    const rawVel = (y - lastNativeScrollY) / (dt * 60);
    lastNativeScrollY = y;
    smoothedVelocity += (rawVel - smoothedVelocity) * (1 - Math.exp(-14 * dt));
    updateSnapshot(y, reducedMotion ? 0 : smoothedVelocity);
  }

  rafId = window.requestAnimationFrame(onFrame);
}

function handleResize(): void {
  measureAll();
  updateSnapshot(readCurrentScrollY(), smoothedVelocity, true);
}

function handleNativeScroll(): void {
  dirty = true;
  if (reducedMotion || !lenis) {
    const y = window.scrollY || document.documentElement.scrollTop || 0;
    updateSnapshot(y, 0);
  }
}

function handleMotionChange(e: MediaQueryListEvent): void {
  reducedMotion = e.matches;
  dirty = true;
  if (reducedMotion) {
    smoothedVelocity = 0;
    destroyLenis();
  } else if (initCount > 0) {
    setupLenis();
  }
  updateSnapshot(readCurrentScrollY(), 0, true);
}

export const scrollStore = {
  init(): () => void {
    if (typeof window === "undefined") return () => {};

    initCount += 1;
    if (initCount === 1) {
      motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      reducedMotion = motionQuery.matches;
      motionQuery.addEventListener("change", handleMotionChange);

      resizeObserver = new ResizeObserver(() => {
        measureAll();
      });
      resizeObserver.observe(document.documentElement);
      if (document.body) resizeObserver.observe(document.body);
      for (const id of SECTION_IDS) {
        const el = ranges[id].el;
        if (el) resizeObserver.observe(el);
      }

      window.addEventListener("resize", handleResize, { passive: true });
      window.addEventListener("scroll", handleNativeScroll, { passive: true });
      document.fonts?.ready.then(() => {
        if (initCount > 0) measureAll();
      });

      setupLenis();
      lastNativeScrollY = window.scrollY || 0;
      lastFrameTime = performance.now();
      measureAll();
      applyAmbientStyles();
      updateSnapshot(readCurrentScrollY(), 0, true);

      rafId = window.requestAnimationFrame(onFrame);
    }

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      initCount = Math.max(0, initCount - 1);
      if (initCount === 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
        window.removeEventListener("resize", handleResize);
        window.removeEventListener("scroll", handleNativeScroll);
        motionQuery?.removeEventListener("change", handleMotionChange);
        motionQuery = null;
        resizeObserver?.disconnect();
        resizeObserver = null;
        destroyLenis();
        appliedPolarity = null;
        lastFrameTime = 0;
        smoothedVelocity = 0;
        if (typeof document !== "undefined") {
          document.documentElement.classList.remove(
            "is-dark-stage",
            "is-cobalt-stage",
            "is-scroll-paused",
            "has-ambient-override",
          );
          document.documentElement.style.removeProperty("--stage-ambient-bg");
          document.documentElement.style.removeProperty("--ambient-bg");
          delete document.documentElement.dataset.stagePolarity;
        }
      }
    };
  },

  registerSection(id: SectionId, el: HTMLElement | null): void {
    const range = ranges[id];
    if (range.el === el) return;
    if (range.el && resizeObserver) {
      resizeObserver.unobserve(range.el);
    }
    range.el = el;
    if (el && resizeObserver) {
      resizeObserver.observe(el);
    }
    if (typeof window !== "undefined") {
      const nativeY = window.scrollY || document.documentElement.scrollTop || 0;
      range.measure(nativeY);
      dirty = true;
      if (initCount > 0) {
        updateSnapshot(readCurrentScrollY(), smoothedVelocity, true);
      }
    }
  },

  subscribe(fn: Subscriber): () => void {
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  },

  getSnapshot(): ScrollSnapshot {
    return snapshot;
  },

  scrollTo(target: string | HTMLElement | number, opts?: { immediate?: boolean }): void {
    if (typeof window === "undefined") return;
    const immediate = Boolean(opts?.immediate || reducedMotion);

    if (lenis && !reducedMotion) {
      lenis.scrollTo(target, { immediate });
      return;
    }

    let top = 0;
    if (typeof target === "number") {
      top = target;
    } else if (typeof target === "string") {
      const found = document.querySelector<HTMLElement>(target);
      if (!found) return;
      top = found.getBoundingClientRect().top + window.scrollY;
    } else {
      top = target.getBoundingClientRect().top + window.scrollY;
    }

    window.scrollTo({
      top: Math.max(0, top),
      behavior: immediate ? "auto" : "smooth",
    });
  },

  setAmbientOverride(bgHex: string | null, isDark?: boolean): void {
    const nextDark = bgHex === null ? null : typeof isDark === "boolean" ? isDark : isHexDark(bgHex);
    if (ambientBgHex === bgHex && ambientIsDark === nextDark) return;
    ambientBgHex = bgHex;
    ambientIsDark = nextDark;
    applyAmbientStyles();
    dirty = true;
    updateSnapshot(readCurrentScrollY(), smoothedVelocity, true);
  },

  setPaused(paused: boolean): void {
    if (isPaused === paused) return;
    isPaused = paused;
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("is-scroll-paused", paused);
    }
    if (lenis) {
      if (paused) lenis.stop();
      else lenis.start();
    }
  },
};
