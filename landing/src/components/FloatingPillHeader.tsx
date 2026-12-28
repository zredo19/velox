
import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useApp } from "@/components/providers";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { MagneticButton } from "@/components/motion/MagneticButton";
import { GITHUB_RELEASES_URL, GITHUB_REPO_URL } from "@/data/velox";
import { VeloxLogo } from "@/components/VeloxMarks";

/**
 * Lusion `#header-right-sound-btn` circular live canvas waveform button.
 * Draws a crisp flat line when muted and blooms into a real-time animated sine wave
 * with a gentle generative Web Audio ambient chord when toggled on.
 */
const AmbientWaveButton: React.FC<{ dark: boolean; locale: "es" | "en" }> = ({
  dark,
  locale,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<{
    ctx: AudioContext;
    gain: GainNode;
    oscs: OscillatorNode[];
  } | null>(null);
  const [playing, setPlaying] = useState(false);

  const toggleSound = () => {
    setPlaying((prev) => {
      const next = !prev;
      try {
        if (next) {
          if (!audioRef.current) {
            const AudioCtx =
              window.AudioContext ||
              (window as unknown as { webkitAudioContext: typeof AudioContext })
                .webkitAudioContext;
            const ctx = new AudioCtx();
            const master = ctx.createGain();
            master.gain.setValueAtTime(0.0001, ctx.currentTime);

            const filter = ctx.createBiquadFilter();
            filter.type = "lowpass";
            filter.frequency.setValueAtTime(340, ctx.currentTime);
            filter.connect(master);
            master.connect(ctx.destination);

            // Warm subtle D-major9 ambient chord (very quiet, non-intrusive)
            const freqs = [146.83, 220.0, 277.18, 329.63];
            const oscs = freqs.map((f, idx) => {
              const osc = ctx.createOscillator();
              osc.type = idx % 2 === 0 ? "sine" : "triangle";
              osc.frequency.setValueAtTime(f, ctx.currentTime);
              const g = ctx.createGain();
              g.gain.setValueAtTime(idx === 0 ? 0.014 : 0.006, ctx.currentTime);
              osc.connect(g);
              g.connect(filter);
              osc.start();
              return osc;
            });

            audioRef.current = { ctx, gain: master, oscs };
          }
          const { ctx, gain } = audioRef.current;
          if (ctx.state === "suspended") void ctx.resume();
          gain.gain.cancelScheduledValues(ctx.currentTime);
          gain.gain.setTargetAtTime(0.45, ctx.currentTime, 0.25);
        } else if (audioRef.current) {
          const { ctx, gain } = audioRef.current;
          gain.gain.cancelScheduledValues(ctx.currentTime);
          gain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.18);
        }
      } catch {
        // Ignore audio API restrictions
      }
      return next;
    });
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        try {
          audioRef.current.oscs.forEach((o) => o.stop());
          void audioRef.current.ctx.close();
        } catch {}
        audioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = 44;
    canvas.width = size * dpr;
    canvas.height = size * dpr;

    let rafId = 0;
    let phase = 0;
    let amp = playing ? 5.5 : 0;

    const draw = () => {
      const targetAmp = playing ? 5.5 : 0;
      amp += (targetAmp - amp) * 0.12;
      phase += playing ? 0.14 : 0.02;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      ctx.beginPath();
      ctx.strokeStyle = playing ? "#ee8fc8" : dark ? "#f4effc" : "#1e1530";
      ctx.lineWidth = 1.65;
      ctx.lineCap = "round";

      const startX = 13;
      const endX = 31;
      const midY = size / 2;
      for (let x = startX; x <= endX; x += 1) {
        const u = (x - startX) / (endX - startX);
        const envelope = Math.sin(u * Math.PI);
        const y = midY + Math.sin(u * Math.PI * 2.4 + phase) * amp * envelope;
        if (x === startX) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      if (playing || amp > 0.08) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [playing, dark]);

  return (
    <button
      type="button"
      onClick={toggleSound}
      className={`floating-wave-btn ${playing ? "is-playing" : ""}`}
      aria-pressed={playing}
      aria-label={
        playing
          ? locale === "es"
            ? "Silenciar ambiente"
            : "Mute ambient sound"
          : locale === "es"
            ? "Activar pulso ambiental"
            : "Enable ambient pulse"
      }
      title={
        playing
          ? locale === "es"
            ? "Sonido ambiental activo"
            : "Ambient pulse on"
          : locale === "es"
            ? "Sonido ambiental"
            : "Ambient sound"
      }
    >
      <canvas ref={canvasRef} className="h-[44px] w-[44px]" aria-hidden="true" />
    </button>
  );
};

/**
 * Floating navigation header matching lusion.co (`#header`):
 *  - Velox glyph + wordmark on the left (inverts ink over the plum night bands)
 *  - Live waveform sound button, ES/EN language pill, DOWNLOAD and MENU pills
 *  - Visible at the top, hides after a deliberate scroll down, returns on scroll up
 */
export const FloatingPillHeader: React.FC = () => {
  const { locale, setLocale } = useApp();
  const { addFrameListener, addLayoutListener, scrollYRef, viewportRef } = useMotionEngine();
  const [visible, setVisible] = useState(true);
  const [overDark, setOverDark] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;

  useEffect(() => {
    let lastVisible = true;
    let lastOverDark = false;
    let prevY = scrollYRef.current;
    let travel = 0; // signed distance scrolled since the last direction change
    let shown = true;
    const bands = { portalTop: 0, portalTravel: 1, portalBottom: 0, darkRanges: [] as [number, number][] };

    const offLayout = addLayoutListener(() => {
      const vh = viewportRef.current.h;
      const portal = docRect(document.getElementById("portal"));
      if (portal) {
        bands.portalTop = portal.top;
        bands.portalTravel = Math.max(1, portal.height - vh);
        bands.portalBottom = portal.bottom;
      }
      bands.darkRanges = ["experience", "contact-stage"]
        .map((id) => docRect(document.getElementById(id)))
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
        .map((r) => [r.top, r.bottom] as [number, number]);
    });

    const check = () => {
      const y = scrollYRef.current;
      const dy = y - prevY;
      prevY = y;
      if (dy !== 0) {
        travel = Math.sign(dy) === Math.sign(travel) ? travel + dy : dy;
        if (travel > 72) shown = false;
        else if (travel < -10) shown = true;
      }
      const nearTop = y < 80;
      const nextVisible = nearTop || shown || menuOpenRef.current;
      if (nextVisible !== lastVisible) {
        lastVisible = nextVisible;
        setVisible(nextVisible);
      }

      let nextDark = false;
      if (bands.portalBottom > 0) {
        const portalProg = (y - bands.portalTop) / bands.portalTravel;
        if (portalProg > 0.35 && bands.portalBottom - y > 64) nextDark = true;
      }
      if (!nextDark) {
        for (const [top, bottom] of bands.darkRanges) {
          if (top - y < 72 && bottom - y > 56) {
            nextDark = true;
            break;
          }
        }
      }
      if (nextDark !== lastOverDark) {
        lastOverDark = nextDark;
        setOverDark(nextDark);
      }
    };

    const offFrame = addFrameListener(check);
    return () => {
      offLayout();
      offFrame();
    };
  }, [addFrameListener, addLayoutListener, scrollYRef, viewportRef]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const es = locale === "es";
  const navLinks = [
    { href: "#velox-hero", label: es ? "Inicio" : "Home" },
    { href: "#approach", label: es ? "Enfoque" : "Approach" },
    { href: "#modules", label: es ? "Módulos" : "Modules" },
    { href: "#experience", label: es ? "Rendimiento" : "Performance" },
    { href: "#shortcuts", label: es ? "Atajos" : "Shortcuts" },
    { href: "#faq", label: es ? "Preguntas" : "FAQ" },
    { href: "#contact", label: es ? "Descargar" : "Download" },
  ];

  return (
    <header
      className={`floating-header ${visible ? "is-visible" : ""} ${
        overDark ? "is-over-dark" : ""
      } ${menuOpen ? "is-menu-open" : ""}`}
      aria-label={es ? "Navegación principal" : "Main navigation"}
    >
      <div
        className={`floating-header-backdrop ${menuOpen ? "is-open" : ""}`}
        onClick={() => setMenuOpen(false)}
        aria-hidden="true"
      />

      <div className="floating-header-bar">
        <a href="#velox-hero" className="floating-wordmark-bare" onClick={() => setMenuOpen(false)}>
          <VeloxLogo className="floating-wordmark-logo" />
          <span>VELOX</span>
        </a>

        <div className="floating-header-actions">
          <MagneticButton strength={0.22}>
            <AmbientWaveButton dark={overDark} locale={locale} />
          </MagneticButton>

          {/* Language switch: Spanish by default, one click to English */}
          <div className="floating-quick-pill" role="group" aria-label={es ? "Idioma" : "Language"}>
            <a
              href="/"
              hrefLang="es"
              onClick={(e) => {
                e.preventDefault();
                setLocale("es");
              }}
              className={`floating-quick-btn ${es ? "is-active" : ""}`}
              aria-current={es ? "true" : undefined}
              lang="es"
              aria-label="Ver en español"
            >
              ES
            </a>
            <span className="floating-quick-sep" aria-hidden="true" />
            <a
              href="/en/"
              hrefLang="en"
              onClick={(e) => {
                e.preventDefault();
                setLocale("en");
              }}
              className={`floating-quick-btn ${!es ? "is-active" : ""}`}
              aria-current={!es ? "true" : undefined}
              lang="en"
              aria-label="View in English"
            >
              EN
            </a>
          </div>

          <MagneticButton strength={0.22}>
            <a
              href={GITHUB_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              onClick={() => setMenuOpen(false)}
              className="floating-talk-pill"
            >
              <span className="floating-talk-arrow" aria-hidden="true">
                <ArrowRight className="h-3.5 w-3.5 stroke-[2.2]" />
              </span>
              <span className="floating-talk-text">{es ? "Descargar" : "Get Velox"}</span>
              <span className="floating-talk-dot" aria-hidden="true" />
            </a>
          </MagneticButton>

          <MagneticButton strength={0.22}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-expanded={menuOpen}
              aria-controls="floating-menu-drawer"
              className={`floating-menu-pill ${menuOpen ? "is-open" : ""}`}
            >
              <span className="floating-menu-label-wrap">
                <span className="floating-menu-label">{es ? "Menú" : "Menu"}</span>
                <span className="floating-menu-label-close" aria-hidden="true">
                  {es ? "Cerrar" : "Close"}
                </span>
              </span>
              <span className="floating-menu-dots" aria-hidden="true">
                <span />
                <span />
              </span>
            </button>
          </MagneticButton>
        </div>
      </div>

      <nav
        id="floating-menu-drawer"
        className={`floating-menu-stack ${menuOpen ? "is-open" : ""}`}
        aria-label={es ? "Secciones de Velox" : "Velox sections"}
      >
        <div className="floating-menu-card floating-menu-links">
          {navLinks.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={() => setMenuOpen(false)}
              className="floating-menu-link"
            >
              <span className="floating-menu-link-bg" aria-hidden="true" />
              <span className="floating-menu-link-inner">
                <span className="floating-menu-link-text">{item.label}</span>
                <span className="floating-menu-link-clone" aria-hidden="true">
                  {item.label}
                </span>
              </span>
              <ArrowRight className="floating-menu-link-arrow h-4 w-4" aria-hidden="true" />
            </a>
          ))}
        </div>

        <a
          href={GITHUB_REPO_URL}
          target="_blank"
          rel="noreferrer"
          onClick={() => setMenuOpen(false)}
          className="floating-menu-card floating-menu-dark-card"
        >
          <div className="floating-menu-dark-texts">
            <span className="floating-menu-dark-kicker">
              {es ? "Código abierto · Rust + Tauri v2" : "Open source · Rust + Tauri v2"}
            </span>
            <span className="floating-menu-dark-title">{es ? "Ver en GitHub" : "View on GitHub"}</span>
          </div>
          <span className="floating-menu-dark-arrows" aria-hidden="true">
            <ArrowUpRight className="floating-menu-arrow-1 h-5 w-5" />
            <ArrowUpRight className="floating-menu-arrow-2 h-5 w-5" />
          </span>
        </a>
      </nav>
    </header>
  );
};
