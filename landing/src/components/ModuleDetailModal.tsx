import { useEffect, useRef } from "react";
import { GITHUB_BLOB_BASE, type ModuleDetailSpec } from "../data/veloxContent";
import { scrollStore } from "../engine/scrollStore";

interface ModuleDetailModalProps {
  module: ModuleDetailSpec | null;
  onClose: () => void;
}

export function ModuleDetailModal({ module, onClose }: ModuleDetailModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!module) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    scrollStore.setPaused(true);
    closeBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      scrollStore.setPaused(false);
      previousFocusRef.current?.focus();
    };
  }, [module, onClose]);

  if (!module) {
    return null;
  }

  return (
    <div
      className="velox-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="velox-module-modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="velox-modal-panel">
        <div className="velox-modal-head">
          <div>
            <div className="velox-modal-tags">
              <span>{module.tags}</span>
            </div>
            <h3 id="velox-module-modal-title" className="velox-modal-title">
              {module.title}
            </h3>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="velox-modal-close"
            onClick={onClose}
            aria-label="Close module technical details"
          >
            Close
          </button>
        </div>

        <p className="velox-modal-summary">{module.summary}</p>

        <div className="velox-modal-specs">
          {module.specs.map((spec) => (
            <div key={spec.label} className="velox-modal-spec">
              <span className="velox-modal-spec-label">{spec.label}</span>
              <span className="velox-modal-spec-value">{spec.value}</span>
            </div>
          ))}
        </div>

        <div className="velox-modal-files">
          <span className="velox-modal-spec-label">Verified repository source</span>
          {module.repoFiles.map((file) => (
            <a
              key={file.path}
              href={`${GITHUB_BLOB_BASE}${file.path}`}
              target="_blank"
              rel="noopener noreferrer"
              className="velox-modal-file-link"
            >
              <span>
                <strong>{file.path}</strong> — {file.role}
              </span>
              <span aria-hidden="true">↗</span>
            </a>
          ))}
        </div>

        <div className="velox-modal-foot">
          <span className="velox-modal-kbd">
            Default shortcut
            <kbd>{module.shortcut}</kbd>
          </span>

          <a
            href={`${GITHUB_BLOB_BASE}${module.repoFiles[0].path}`}
            target="_blank"
            rel="noopener noreferrer"
            className="velox-pill"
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
            <span>Read source on GitHub</span>
          </a>
        </div>
      </div>
    </div>
  );
}
