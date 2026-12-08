import React, { useState } from "react";
import { ArrowRight, ArrowUp, Check, Copy } from "lucide-react";
import { useApp } from "@/components/providers";
import { useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { LusionPillButton } from "@/components/motion/LusionPillButton";
import { MagneticButton } from "@/components/motion/MagneticButton";
import { SplitWaveHeadline } from "@/components/motion/SplitWaveHeadline";
import { VeloxLogo } from "@/components/VeloxMarks";
import {
  CLONE_COMMAND,
  GITHUB_BLOB_BASE,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
} from "@/data/velox";
import { copyToClipboard } from "@/lib/utils";

export const SiteFooter: React.FC = () => {
  const { locale } = useApp();
  const { scrollTo } = useMotionEngine();
  const [copied, setCopied] = useState(false);
  const es = locale === "es";

  const handleCopyClone = async () => {
    await copyToClipboard(CLONE_COMMAND);
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  return (
    <footer id="contact" className="site-footer-v3">
      {/* Lusion `#end-section` plum climax with per-letter dual-slot wave CTA */}
      <div id="contact-stage" className="closing-stage closing-stage--cinematic">
        <div className="closing-stage-glow" aria-hidden="true" />
        <span className="closing-cross closing-cross--tl" aria-hidden="true" />
        <span className="closing-cross closing-cross--tr" aria-hidden="true" />
        <span className="closing-cross closing-cross--bl" aria-hidden="true" />
        <span className="closing-cross closing-cross--br" aria-hidden="true" />

        <div className="closing-inner">
          <span className="closing-eyebrow">
            {es
              ? "CÓDIGO ABIERTO · WINDOWS 10/11 · RUST + TAURI V2"
              : "OPEN SOURCE · WINDOWS 10/11 · RUST + TAURI V2"}
          </span>

          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noreferrer"
            data-cursor={es ? "DESCARGAR ↗" : "DOWNLOAD ↗"}
            className="closing-wave-link"
            aria-label={es ? "Descargar Velox para Windows" : "Download Velox for Windows"}
          >
            <SplitWaveHeadline lines={es ? ["Libera a", "tus agentes"] : ["Unleash", "your agents"]} />
          </a>

          <p className="closing-subcopy">
            {es
              ? "Claude Code, Antigravity, Codex y OpenCode en un solo escritorio nativo: 42 MB, pestañas dormidas a 0 MB y un gateway MCP para todos."
              : "Claude Code, Antigravity, Codex and OpenCode in one native desktop: 42 MB, sleeping tabs at 0 MB and one MCP gateway for all of them."}
          </p>

          <div className="closing-actions">
            <LusionPillButton
              label={es ? "Descargar para Windows" : "Download for Windows"}
              href={GITHUB_RELEASES_URL}
              external
              variant="light"
            />
            <LusionPillButton
              label={copied ? (es ? "Comando copiado" : "Command copied") : "git clone velox"}
              onClick={handleCopyClone}
              variant="glass"
            />
          </div>

          <div className="closing-quick-copy" aria-live="polite">
            {copied ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-300">
                <Check className="h-3.5 w-3.5" />
                {es ? "Copiado: " : "Copied: "}
                {CLONE_COMMAND}
              </span>
            ) : (
              <span className="inline-flex items-center justify-center gap-1.5 text-white/55">
                <Copy className="hidden h-3 w-3 shrink-0 sm:inline-block" />
                {es
                  ? "Compila desde el código: pnpm install · pnpm tauri build"
                  : "Build from source: pnpm install · pnpm tauri build"}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="footer-bottom-v3">
        <div className="footer-bottom-row">
          <a href="#velox-hero" className="footer-brand">
            <VeloxLogo className="footer-brand-logo" />
            velox
          </a>

          <nav className="footer-nav-v3" aria-label={es ? "Enlaces del proyecto" : "Project links"}>
            <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
              github ↗
            </a>
            <a href={GITHUB_RELEASES_URL} target="_blank" rel="noreferrer">
              releases ↗
            </a>
            <a href={`${GITHUB_BLOB_BASE}docs/ARCHITECTURE.md`} target="_blank" rel="noreferrer">
              {es ? "arquitectura ↗" : "architecture ↗"}
            </a>
            <a href={`${GITHUB_BLOB_BASE}docs/online/SETUP.md`} target="_blank" rel="noreferrer">
              velox online ↗
            </a>
          </nav>

          <MagneticButton strength={0.28}>
            <button
              type="button"
              onClick={() => scrollTo(0)}
              className="footer-up-btn"
              aria-label={es ? "Volver arriba" : "Back to top"}
            >
              <ArrowUp className="footer-up-arrow-1 h-4 w-4" aria-hidden="true" />
              <ArrowUp className="footer-up-arrow-2 h-4 w-4" aria-hidden="true" />
            </button>
          </MagneticButton>
        </div>

        <div className="footer-credits-row">
          <span>
            {es
              ? "Hecho con Rust, Tauri v2, portable-pty y xterm.js. Las marcas de cada agente pertenecen a sus dueños."
              : "Built with Rust, Tauri v2, portable-pty and xterm.js. Agent marks belong to their owners."}
          </span>
          <span>santiago, chile · 2026</span>
        </div>
      </div>

      {/* Lusion `#scroll-nav-section` dark bottom navigation bar */}
      <a
        href={GITHUB_REPO_URL}
        target="_blank"
        rel="noreferrer"
        className="scroll-nav-strip"
        data-cursor={es ? "ABRIR ↗" : "OPEN ↗"}
      >
        <div className="scroll-nav-strip-inner">
          <div className="scroll-nav-strip-subtitle">
            {es ? "SIGUIENTE · CÓDIGO FUENTE" : "NEXT UP · SOURCE CODE"}
          </div>
          <div className="scroll-nav-strip-main">
            <span className="scroll-nav-strip-title">zredo19/velox</span>
            <div className="scroll-nav-strip-next">
              <span>{es ? "VER REPO" : "VIEW REPO"}</span>
              <span className="scroll-nav-strip-bar" aria-hidden="true">
                <span className="scroll-nav-strip-bar-fill" />
              </span>
              <ArrowRight className="scroll-nav-strip-arrow h-5 w-5" aria-hidden="true" />
            </div>
          </div>
        </div>
      </a>
    </footer>
  );
};
