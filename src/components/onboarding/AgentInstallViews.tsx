import { useCallback, useEffect, useState } from "react";
import { Check, Download, ExternalLink, TriangleAlert, X } from "lucide-react";
import { useT } from "../../i18n";
import {
  AGENT_PRODUCT_NAMES,
  dispatchAgentInstall,
  type AgentInstallerInfo,
  type AgentInstallJob,
} from "../../lib/agentInstall";
import { agentInstallApi } from "../../lib/agentInstallApi";
import { getErrorMessage } from "../../lib/errors";
import { AGENT_INSTALL_URLS } from "../../lib/onboardingState";
import type { AgentKind } from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";
import { IconButton, ModalShell } from "../ui";

const PRIMARY_BUTTON =
  "rounded-[var(--velox-radius-md)] bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.985] text-[var(--velox-accent-fg)] text-[length:var(--velox-text-sm)] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed";
const QUIET_BUTTON =
  "rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40";
const LINK =
  "inline-flex items-center gap-1 text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-accent-text,var(--velox-accent-soft))] hover:underline";

const cancel = () => dispatchAgentInstall({ type: "cancel" });

export interface AgentInstallDialogProps {
  kind: AgentKind;
  onConfirm: (kind: AgentKind) => Promise<void>;
}

/** Shows the exact vendor command and runs it only after the user accepts. */
export function AgentInstallDialog({ kind, onConfirm }: AgentInstallDialogProps) {
  const t = useT();
  const [info, setInfo] = useState<AgentInstallerInfo | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agent = AGENT_PRODUCT_NAMES[kind];

  useEffect(() => {
    let active = true;
    agentInstallApi
      .listInstallers()
      .then((list) => {
        if (active) setInfo(list.find((i) => i.kind === kind) ?? null);
      })
      .catch((err) => {
        if (active) setError(getErrorMessage(err, t("agentInstall.error")));
      });
    return () => {
      active = false;
    };
  }, [kind, t]);

  const handleConfirm = () => {
    setStarting(true);
    setError(null);
    onConfirm(kind).catch((err) => {
      setStarting(false);
      setError(getErrorMessage(err, t("agentInstall.error")));
    });
  };

  return (
    <ModalShell
      open
      onClose={cancel}
      title={t("agentInstall.title", { agent })}
      icon={<Download />}
      width="md"
      titleId="velox-agent-install-title"
      footer={
        <>
          <button type="button" onClick={cancel} className={`h-8 px-3.5 ${QUIET_BUTTON}`}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={!info || info.missingNode || starting}
            onClick={handleConfirm}
            className={`h-8 px-4 ${PRIMARY_BUTTON}`}
          >
            {starting ? t("agentInstall.starting") : t("agentInstall.confirm")}
          </button>
        </>
      }
    >
      {info && (
        <div className="space-y-3.5 text-[length:var(--velox-text-sm)] leading-relaxed text-[var(--velox-ink-secondary)]">
          <p>{t("agentInstall.intro", { agent, vendor: info.vendor })}</p>
          <div>
            <div className="mb-1.5 text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink-muted)]">
              {t("agentInstall.commandLabel")}
            </div>
            <code className="block px-3 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border-strong)] font-mono text-[12.5px] text-[var(--velox-ink)] break-all select-text">
              {info.command}
            </code>
          </div>
          <p>{t("agentInstall.terms", { agent, vendor: info.vendor })}</p>
          <p>{t("agentInstall.signIn", { agent })}</p>
          {info.missingNode && (
            <div
              role="alert"
              className="flex items-start gap-2 px-3 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border-strong)] text-[var(--velox-ink)]"
            >
              <TriangleAlert className="mt-0.5 w-4 h-4 shrink-0 text-[var(--velox-danger-text)]" />
              <div className="space-y-1">
                <p>{t("agentInstall.missingNode", { agent })}</p>
                <a href="https://nodejs.org/" target="_blank" rel="noreferrer" className={LINK}>
                  nodejs.org
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          )}
          <a href={info.docsUrl} target="_blank" rel="noreferrer" className={LINK}>
            {t("agentInstall.officialPage", { vendor: info.vendor })}
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="mt-3 text-[length:var(--velox-text-sm)] text-[var(--velox-danger-text)]"
        >
          {error}
        </p>
      )}
    </ModalShell>
  );
}

export interface AgentInstallCardsProps {
  jobs: readonly AgentInstallJob[];
  onOpenAgent: (kind: AgentKind) => void;
  onCheckAgain: () => Promise<void>;
}

/** One small card per installer, over the corner of the terminal it runs in. */
export function AgentInstallCards({ jobs, onOpenAgent, onCheckAgain }: AgentInstallCardsProps) {
  return (
    <div
      // Left of a docked right panel: over the browser page, a card would hide it.
      style={{ right: "calc(var(--velox-right-dock, 0px) + 1.25rem)" }}
      data-corner-notice
      className="fixed bottom-5 z-[var(--velox-z-toast)] w-[340px] max-w-[calc(100vw-2.5rem)] space-y-2"
    >
      {jobs.map((job) => (
        <AgentInstallCard
          key={job.kind}
          job={job}
          onOpenAgent={onOpenAgent}
          onCheckAgain={onCheckAgain}
        />
      ))}
    </div>
  );
}

function AgentInstallCard({
  job,
  onOpenAgent,
  onCheckAgain,
}: { job: AgentInstallJob } & Omit<AgentInstallCardsProps, "jobs">) {
  const t = useT();
  const [checking, setChecking] = useState(false);
  const agent = AGENT_PRODUCT_NAMES[job.kind];
  const docsUrl = AGENT_INSTALL_URLS[job.kind];

  const handleCheck = useCallback(() => {
    setChecking(true);
    onCheckAgain()
      .catch(() => {})
      .finally(() => setChecking(false));
  }, [onCheckAgain]);

  return (
    <div
      role="status"
      className="flex items-start gap-3 p-3 rounded-[var(--velox-radius-lg)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-toast)] animate-velox-toast-in"
    >
      <div className="relative mt-0.5 w-8 h-8 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border)] flex items-center justify-center shrink-0">
        <AgentIcon kind={job.kind} className="w-4 h-4" active={job.phase === "installed"} />
        {job.phase === "installed" && (
          <Check className="absolute -bottom-1 -right-1 w-3.5 h-3.5 p-0.5 rounded-full bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] stroke-[4]" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[length:var(--velox-text-md)] font-semibold text-[var(--velox-ink)]">
          {t(`agentInstall.card.${job.phase}`, { agent })}
        </div>
        <p className="mt-0.5 text-[length:var(--velox-text-sm)] leading-snug text-[var(--velox-ink-muted)]">
          {t(`agentInstall.card.${job.phase}Hint`, { agent })}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {job.phase === "installed" ? (
            <button
              type="button"
              onClick={() => onOpenAgent(job.kind)}
              className={`h-7 px-3 ${PRIMARY_BUTTON}`}
            >
              {t("agentInstall.openAndSignIn")}
            </button>
          ) : (
            <button
              type="button"
              disabled={checking}
              onClick={handleCheck}
              className={`h-7 px-2.5 -ml-2.5 ${QUIET_BUTTON}`}
            >
              {t("agentInstall.checkAgain")}
            </button>
          )}
          {job.phase === "failed" && docsUrl && (
            <a href={docsUrl} target="_blank" rel="noreferrer" className={LINK}>
              {t("onboarding.agents.howToInstall")}
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      </div>
      {job.phase !== "running" && (
        <IconButton
          size="sm"
          label={t("common.close")}
          onClick={() => dispatchAgentInstall({ type: "dismiss", kind: job.kind })}
        >
          <X className="w-3.5 h-3.5" />
        </IconButton>
      )}
    </div>
  );
}
