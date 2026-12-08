import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { LusionPillButton } from "@/components/motion/LusionPillButton";
import type { Locale } from "@/components/providers";
import { GITHUB_BLOB_BASE, type VeloxModule } from "@/data/velox";

interface ModuleDetailModalProps {
  module: VeloxModule | null;
  locale: Locale;
  onClose: () => void;
}

/** Technical sheet for a core module: specs, verified source files and its shortcut. */
export function ModuleDetailModal({ module, locale, onClose }: ModuleDetailModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const es = locale === "es";

  useEffect(() => {
    if (!module) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    document.documentElement.classList.add("vx-modal-open");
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
      document.documentElement.classList.remove("vx-modal-open");
      previousFocusRef.current?.focus();
    };
  }, [module, onClose]);

  if (!module) return null;

  return (
    <div
      className="vx-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vx-module-modal-title"
      data-lenis-prevent=""
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="vx-modal-panel">
        <div className="vx-modal-media">
          <img src={module.image} alt="" width={1536} height={1024} />
          <span className="module-card-badge">{module.badge[locale]}</span>
        </div>

        <div className="vx-modal-body">
          <div className="vx-modal-head">
            <div>
              <span className="vx-modal-tags">{module.tags}</span>
              <h3 id="vx-module-modal-title" className="vx-modal-title">
                {module.title[locale]}
              </h3>
            </div>
            <button
              ref={closeBtnRef}
              type="button"
              className="vx-modal-close"
              onClick={onClose}
              aria-label={es ? "Cerrar detalle del módulo" : "Close module details"}
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <p className="vx-modal-summary">{module.summary[locale]}</p>

          <dl className="vx-modal-specs">
            {module.specs.map((spec) => (
              <div key={spec.label.en} className="vx-modal-spec">
                <dt>{spec.label[locale]}</dt>
                <dd>{spec.value}</dd>
              </div>
            ))}
          </dl>

          <div className="vx-modal-files">
            <span className="vx-modal-files-label">{es ? "Código fuente verificado" : "Verified source files"}</span>
            {module.repoFiles.map((file) => (
              <a
                key={file.path}
                href={`${GITHUB_BLOB_BASE}${file.path}`}
                target="_blank"
                rel="noopener noreferrer"
                className="vx-modal-file"
              >
                <code>{file.path}</code>
                <span>{file.role[locale]}</span>
                <span aria-hidden="true">↗</span>
              </a>
            ))}
          </div>

          <div className="vx-modal-foot">
            <span className="vx-modal-kbd">
              {es ? "Atajo" : "Shortcut"} <kbd className="vx-kbd">{module.shortcut}</kbd>
            </span>
            <LusionPillButton
              label={es ? "Ver código en GitHub" : "Read source on GitHub"}
              href={`${GITHUB_BLOB_BASE}${module.repoFiles[0].path}`}
              external
              variant="dark"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
