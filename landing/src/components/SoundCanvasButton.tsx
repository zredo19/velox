import { useEffect, useRef, useState } from "react";
import { flowAudio } from "../engine/flowAudio";

export function SoundCanvasButton() {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [playing, setPlaying] = useState(() => flowAudio.getState().playing);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    const unsubscribe = flowAudio.subscribe((next) => {
      setPlaying(next.playing);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const button = buttonRef.current;
    if (!canvas || !button) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = 26;
    const height = 18;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let rafId = 0;
    let phase = 0;
    let visualAmp = playing ? 0.3 : 0;
    let colorTransitionUntil = performance.now() + 360;
    let disposed = false;

    const reducedMotion =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;

    const drawFrame = (now = performance.now()) => {
      if (disposed) return;

      const liveAmp = flowAudio.getAmplitude();
      const targetAmp = playing ? Math.max(0.28, liveAmp) : 0;
      visualAmp += (targetAmp - visualAmp) * 0.14;
      if (!playing && visualAmp < 0.004) {
        visualAmp = 0;
      }

      phase += playing ? 0.14 + liveAmp * 0.12 : 0.06;

      ctx.clearRect(0, 0, width, height);
      const stroke = hovered ? "#FFFFFF" : window.getComputedStyle(button).color || "#0A0D14";
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const midY = height / 2;
      const padX = 2;
      const span = width - padX * 2;
      const maxPeak = 6.2 * visualAmp;

      ctx.beginPath();
      const steps = 28;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const x = padX + u * span;
        // Hann window keeps left/right wave endpoints anchored cleanly at the midline
        const envelope = Math.sin(u * Math.PI);
        const wave =
          Math.sin(u * Math.PI * 2.5 - phase) * 0.72 +
          Math.sin(u * Math.PI * 5.0 - phase * 1.45) * 0.28;
        const y = midY + wave * envelope * maxPeak;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      const keepAnimating = playing || visualAmp > 0.004 || now < colorTransitionUntil;
      if (!reducedMotion && keepAnimating) {
        rafId = window.requestAnimationFrame(drawFrame);
      } else {
        rafId = 0;
      }
    };

    drawFrame();

    // Redraw static wave line if stage polarity changes computed color while muted
    const observer = new MutationObserver(() => {
      colorTransitionUntil = performance.now() + 360;
      if (rafId === 0) {
        drawFrame();
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [playing, hovered]);

  const handleToggle = () => {
    void flowAudio.toggle();
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`velox-sound-btn${playing ? " is-active" : ""}`}
      onClick={handleToggle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-pressed={playing}
      aria-label={playing ? "Mute Flow Mode audio" : "Enable Flow Mode ambient audio"}
      title={playing ? "Flow Mode audio: On" : "Flow Mode audio: Off"}
    >
      <canvas ref={canvasRef} className="velox-sound-canvas" aria-hidden="true" />
    </button>
  );
}
