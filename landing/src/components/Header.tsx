import { useCallback, useEffect, useRef, useState } from "react";
import {
  CLONE_COMMAND,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
  NAV_ITEMS,
} from "../data/veloxContent";
import type { SectionId } from "../engine/contracts";
import { scrollStore } from "../engine/scrollStore";
import { SoundCanvasButton } from "./SoundCanvasButton";
import { VeloxLogo } from "./VeloxMarks";

export function Header() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<SectionId>("hero");
  const [copiedClone, setCopiedClone] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const unsubscribe = scrollStore.subscribe((snap) => {
      const order: readonly SectionId[] = ["end", "portal", "modules", "reel", "hero"];
      for (const id of order) {
        const range = snap.sections[id];
        if (range.isInView && range.enterProgress > 0.14) {
          setActiveSection((prev) => (prev === id ? prev : id));
          return;
        }
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleNavigate = useCallback((selector: string) => {
    setMenuOpen(false);
    scrollStore.scrollTo(selector);
  }, []);

  const handleCopyClone = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(CLONE_COMMAND);
      setCopiedClone(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedClone(false), 1800);
    } catch {
      setCopiedClone(false);
    }
  }, []);

  return (
    <>
      <header id="velox-header">
        <a
          href="#velox-hero"
          className="velox-header-brand"
          aria-label="Velox home"
          onClick={(event) => {
            event.preventDefault();
            handleNavigate("#velox-hero");
          }}
        >
          <VeloxLogo className="velox-header-brand-icon" monochrome />
          <span className="velox-header-brand-word">VELOX</span>
        </a>

        <div className="velox-header-controls">
          <SoundCanvasButton />

          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="velox-pill velox-cta-pill"
          >
            <span className="velox-pill-indicator" aria-hidden="true">
              <span className="velox-pill-dot" />
              <svg className="velox-pill-arrow" viewBox="0 0 16 16" fill="none">
                <path
                  d="M3 8h10M9.5 4.2L13.3 8l-3.8 3.8"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="velox-roll-text">
              <span className="velox-roll-inner">
                <span>GET VELOX</span>
                <span className="velox-roll-clone" aria-hidden="true">
                  GET VELOX
                </span>
              </span>
            </span>
          </a>

          <button
            ref={menuButtonRef}
            type="button"
            className={`velox-menu-pill${menuOpen ? " is-open" : ""}`}
            aria-expanded={menuOpen}
            aria-controls="velox-nav-menu"
            aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span className="velox-menu-label-mask">
              <span className="velox-menu-label-stack">
                <span>MENU</span>
                <span>CLOSE</span>
              </span>
            </span>
            <span className="velox-menu-dots" aria-hidden="true">
              <span />
              <span />
            </span>
          </button>
        </div>
      </header>

      <div
        className={`velox-nav-backdrop${menuOpen ? " is-open" : ""}`}
        aria-hidden="true"
        onClick={() => setMenuOpen(false)}
      />

      <nav
        id="velox-nav-menu"
        className={`velox-nav-dropdown${menuOpen ? " is-open" : ""}`}
        aria-label="Primary navigation"
        aria-hidden={!menuOpen}
      >
        <div className="velox-nav-block velox-nav-block--links">
          <ul>
            {NAV_ITEMS.map((item) => {
              const isActive = activeSection === item.sectionId;
              return (
                <li key={item.sectionId}>
                  <button
                    type="button"
                    tabIndex={menuOpen ? 0 : -1}
                    className={`velox-nav-link${isActive ? " is-active" : ""}`}
                    onClick={() => handleNavigate(item.targetSelector)}
                  >
                    <span className="velox-roll-text">
                      <span className="velox-roll-inner">
                        <span>{item.label}</span>
                        <span className="velox-roll-clone" aria-hidden="true">
                          {item.label}
                        </span>
                      </span>
                    </span>
                    <span className="velox-nav-link-dot" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="velox-nav-block velox-nav-block--clone">
          <div className="velox-nav-clone-head">
            <span className="velox-nav-clone-label">Quick clone</span>
            <span className="velox-nav-clone-label">Rust · Tauri v2</span>
          </div>
          <button
            type="button"
            tabIndex={menuOpen ? 0 : -1}
            className="velox-nav-clone-btn"
            onClick={() => void handleCopyClone()}
            aria-label="Copy git clone command"
          >
            <code className="velox-nav-clone-code">{CLONE_COMMAND}</code>
            <span className="velox-nav-clone-status">{copiedClone ? "Copied" : "Copy"}</span>
          </button>
        </div>

        <div className="velox-nav-block velox-nav-block--repo">
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            tabIndex={menuOpen ? 0 : -1}
            className="velox-nav-repo-link"
          >
            <span className="velox-nav-repo-left">
              <VeloxLogo className="velox-nav-repo-icon" />
              <span>
                <span className="velox-nav-repo-kicker">GITHUB REPO</span>
                <span className="velox-nav-repo-title">zredo19/velox</span>
              </span>
            </span>
            <span className="velox-nav-repo-arrow" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path
                  d="M4.5 11.5L11.5 4.5M6 4.5h5.5V10"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          </a>
        </div>
      </nav>
    </>
  );
}
