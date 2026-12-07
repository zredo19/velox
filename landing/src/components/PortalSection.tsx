import { useEffect, useRef, useState } from "react";
import { scrollStore } from "../engine/scrollStore";
import { VeloxThemeSandbox } from "./VeloxThemeSandbox";

interface PortalSectionProps {
  sectionRef: (el: HTMLElement | null) => void;
  webglFallback: boolean;
}

function bandAlpha(p: number, inStart: number, inEnd: number, outStart: number, outEnd: number): number {
  if (p <= inStart || p >= outEnd) return 0;
  if (p < inEnd) return (p - inStart) / Math.max(0.0001, inEnd - inStart);
  if (p > outStart) return (outEnd - p) / Math.max(0.0001, outEnd - outStart);
  return 1;
}

export function PortalSection({ sectionRef, webglFallback }: PortalSectionProps) {
  const phaseIntroRef = useRef<HTMLDivElement | null>(null);
  const phaseManifestoRef = useRef<HTMLDivElement | null>(null);
  const phaseTunnelRef = useRef<HTMLDivElement | null>(null);
  const phaseSandboxRef = useRef<HTMLDivElement | null>(null);
  const tunnelStatusRef = useRef<HTMLSpanElement | null>(null);
  const ringRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [sandboxInteractive, setSandboxInteractive] = useState(false);

  useEffect(() => {
    const apply = (p: number, reducedMotion: boolean) => {
      if (reducedMotion) {
        setSandboxInteractive(true);
        return;
      }

      // Phase 1: 0.00 .. 0.22 editorial intro
      const introA = p <= 0.14 ? 1 : Math.max(0, 1 - (p - 0.14) / 0.08);
      if (phaseIntroRef.current) {
        phaseIntroRef.current.style.opacity = introA.toFixed(3);
        const shiftY = Math.max(0, (p - 0.06) / 0.16) * -36;
        phaseIntroRef.current.style.transform = `translate3d(0, ${shiftY.toFixed(1)}px, 0)`;
        phaseIntroRef.current.style.visibility = introA > 0.01 ? "visible" : "hidden";
      }

      // Phase 2: 0.22 .. 0.46 centered 3-line display
      const manA = bandAlpha(p, 0.2, 0.27, 0.4, 0.47);
      if (phaseManifestoRef.current) {
        const local = Math.min(1, Math.max(0, (p - 0.2) / 0.27));
        const scale = 0.94 + local * 0.1;
        phaseManifestoRef.current.style.opacity = manA.toFixed(3);
        phaseManifestoRef.current.style.transform = `scale(${scale.toFixed(4)})`;
        phaseManifestoRef.current.style.visibility = manA > 0.01 ? "visible" : "hidden";
      }

      // Phase 3: 0.46 .. 0.82 WebGL 3D tunnel flight
      const tunA = bandAlpha(p, 0.45, 0.52, 0.76, 0.83);
      if (phaseTunnelRef.current) {
        phaseTunnelRef.current.style.opacity = tunA.toFixed(3);
        phaseTunnelRef.current.style.visibility = tunA > 0.01 ? "visible" : "hidden";
      }

      const tunnelProgress = Math.min(1, Math.max(0, (p - 0.46) / 0.36));
      if (tunnelStatusRef.current) {
        if (tunnelProgress < 0.33) {
          tunnelStatusRef.current.textContent = "STAGE 01 · 0 MB SLEEPING SNAPSHOT";
        } else if (tunnelProgress < 0.66) {
          tunnelStatusRef.current.textContent = "STAGE 02 · CONPTY + JOB OBJECT WAKE";
        } else {
          tunnelStatusRef.current.textContent = "STAGE 03 · 127.0.0.1:43111 MCP READY";
        }
      }

      if (webglFallback) {
        ringRefs.current.forEach((ring, idx) => {
          if (!ring) return;
          const depth = (idx / 6 + tunnelProgress * 1.8) % 1;
          const size = 12 + depth * 125;
          ring.style.width = `${size.toFixed(1)}vmax`;
          ring.style.height = `${size.toFixed(1)}vmax`;
          ring.style.opacity = ((1 - depth) * 0.65).toFixed(3);
        });
      }

      // Phase 4: 0.82 .. 1.00 live theme sandbox reveal
      const sbA = p <= 0.8 ? 0 : Math.min(1, (p - 0.8) / 0.1);
      if (phaseSandboxRef.current) {
        const y = (1 - sbA) * 32;
        const scale = 0.96 + sbA * 0.04;
        phaseSandboxRef.current.style.opacity = sbA.toFixed(3);
        phaseSandboxRef.current.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
        phaseSandboxRef.current.style.visibility = sbA > 0.01 ? "visible" : "hidden";
      }

      const nextInteractive = sbA > 0.6;
      setSandboxInteractive((prev) => (prev === nextInteractive ? prev : nextInteractive));
    };

    const initial = scrollStore.getSnapshot();
    apply(initial.sections.portal.stickyProgress, initial.reducedMotion);

    return scrollStore.subscribe((snap) => {
      apply(snap.sections.portal.stickyProgress, snap.reducedMotion);
    });
  }, [webglFallback]);

  return (
    <section
      id="velox-portal"
      ref={sectionRef}
      className="velox-portal"
      aria-label="Velox architecture and interactive theme sandbox"
    >
      <div className="velox-portal-sticky">
        {/* Phase 1 (0.00 .. 0.22): Intro Editorial */}
        <div ref={phaseIntroRef} className="velox-portal-phase">
          <div className="velox-grid">
            <h2 className="velox-portal-intro-title">
              Built in Rust.
              <br />
              Open to Everyone.
            </h2>
            <div className="velox-portal-intro-copy">
              <p>
                Running five coding agents in Electron windows burns gigabytes of RAM and leaves
                orphaned Node and Python subprocesses behind. Velox replaces that sprawl with a
                native Tauri v2 and Rust backend.
              </p>
              <p>
                Every PTY and stdio MCP server lives inside a Windows Job Object. Sleeping sessions
                hold zero megabytes until you click them back into context with their native resume
                flags.
              </p>
            </div>
          </div>
        </div>

        {/* Phase 2 (0.22 .. 0.46): Centered 3-line display */}
        <div ref={phaseManifestoRef} className="velox-portal-phase">
          <p className="velox-portal-manifesto">
            <span>SLEEP AT ZERO RAM</span>
            <span>WAKE ON CLICK</span>
            <span>OWN EVERY PROCESS</span>
          </p>
        </div>

        {/* Phase 3 (0.46 .. 0.82): WebGL 3D tunnel flight HUD (+ CSS rings fallback) */}
        <div
          ref={phaseTunnelRef}
          className="velox-portal-phase velox-portal-phase--tunnel"
          aria-hidden="true"
        >
          {webglFallback && (
            <div className="velox-portal-tunnel-fallback">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  ref={(el) => {
                    ringRefs.current[idx] = el;
                  }}
                  className="velox-portal-ring"
                />
              ))}
            </div>
          )}
          <div className="velox-portal-tunnel-hud">
            <div className="velox-portal-tunnel-row">
              <span className="velox-cross" />
              <span ref={tunnelStatusRef}>STAGE 01 · 0 MB SLEEPING SNAPSHOT</span>
              <span className="velox-cross" />
            </div>
            <div className="velox-portal-tunnel-row">
              <span className="velox-cross" />
              <span>TAURI V2 · PORTABLE-PTY · AXUM 0.8</span>
              <span className="velox-cross" />
            </div>
          </div>
        </div>

        {/* Phase 4 (0.82 .. 1.00): Embedded interactive VeloxThemeSandbox */}
        <div
          ref={phaseSandboxRef}
          className={`velox-portal-phase${sandboxInteractive ? " is-interactive" : ""}`}
        >
          <div className="velox-portal-sandbox-wrap">
            <VeloxThemeSandbox />
          </div>
        </div>
      </div>
    </section>
  );
}
