import { useCallback, useEffect, useRef, useState } from "react";
import {
  BUILD_LOCAL_SNIPPET,
  FOOTER_LINKS,
  SUPPORTED_AGENTS,
} from "../data/veloxContent";
import { scrollStore } from "../engine/scrollStore";
import { AgentBrandMark, VeloxLogo } from "./VeloxMarks";

interface FooterSectionProps {
  sectionRef: (el: HTMLElement | null) => void;
}

export function FooterSection({ sectionRef }: FooterSectionProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => window.clearTimeout(timerRef.current);
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(BUILD_LOCAL_SNIPPET);
      setCopied(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }, []);

  return (
    <footer id="velox-footer" ref={sectionRef} className="velox-footer">
      <div className="velox-grid velox-footer-top">
        <div className="velox-footer-brand-col">
          <div className="velox-footer-logo-row">
            <VeloxLogo className="velox-header-brand-icon" />
            <span>Velox</span>
          </div>
          <p className="velox-footer-desc">
            Lightweight Rust Agentic Development Environment terminal for Windows 10/11. Ships with
            ConPTY process isolation, lazy session hibernation, and an embedded scale-to-zero MCP
            gateway.
          </p>

          <div className="velox-footer-snippet">
            <div className="velox-footer-snippet-head">
              <span>Build locally from source</span>
              <button
                type="button"
                className="velox-footer-copy-btn"
                onClick={() => void handleCopy()}
              >
                {copied ? "Copied" : "Copy snippet"}
              </button>
            </div>
            <pre className="velox-footer-code">
              <code>{BUILD_LOCAL_SNIPPET}</code>
            </pre>
          </div>
        </div>

        <div className="velox-footer-links-col">
          <h3 className="velox-footer-col-title">Resources</h3>
          <ul>
            {FOOTER_LINKS.map((item) => (
              <li key={item.href}>
                <a
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="velox-footer-link"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </div>

        <div className="velox-footer-agents-col">
          <h3 className="velox-footer-col-title">Supported agents</h3>
          <div className="velox-footer-agents-grid">
            {SUPPORTED_AGENTS.map((agent) => (
              <div key={agent.id} className="velox-footer-agent-badge">
                <AgentBrandMark
                  agent={agent.id}
                  className="velox-footer-agent-icon"
                  lightSurface
                />
                <span>{agent.name}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="velox-footer-bottom">
        <span>Open Source · Built with Rust, Tauri v2, portable-pty &amp; xterm.js</span>
        <button
          type="button"
          className="velox-top-btn"
          onClick={() => scrollStore.scrollTo(0)}
          aria-label="Scroll back to top"
        >
          <span>Back to top</span>
          <span aria-hidden="true">↑</span>
        </button>
      </div>
    </footer>
  );
}
