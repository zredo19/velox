import { memo, useCallback, useEffect, useState } from "react";
import { AlertCircle, Globe, KeyRound, Link2, Smartphone } from "lucide-react";
import { VeloxLogo } from "../../components/icons/AgentIcons.tsx";
import { PairError } from "../connection.ts";
import { getMobileLocale, toggleMobileLocale, useMobileT } from "../i18n.ts";
import { defaultDeviceName, normalizePairCode, parsePairParams } from "../protocol.ts";

export interface RemotePairTarget {
  pcEndpointId: string;
  relayUrl: string | null;
  machineName: string | null;
}

export interface PairViewProps {
  autoPairing: boolean;
  authExpired: boolean;
  hosted?: boolean;
  remoteTarget?: RemotePairTarget | null;
  initialError?: string | null;
  onPair: (
    code: string,
    deviceName: string,
    overrideTarget?: RemotePairTarget | null,
  ) => Promise<void>;
}

export const PairView = memo(function PairView({
  autoPairing,
  authExpired,
  hosted = false,
  remoteTarget = null,
  initialError = null,
  onPair,
}: PairViewProps) {
  const t = useMobileT();
  const locale = getMobileLocale();
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState(() => defaultDeviceName());
  const [pastedTarget, setPastedTarget] = useState<RemotePairTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  useEffect(() => {
    setError(initialError);
  }, [initialError]);

  const effectiveTarget = pastedTarget ?? remoteTarget;

  const tryApplyLink = useCallback((raw: string): boolean => {
    if (!raw.includes("#") && !raw.includes("pair=")) return false;
    const parsed = parsePairParams(raw);
    if (!parsed) return false;
    setCode(parsed.code);
    if (parsed.pcEndpointId) {
      setPastedTarget({
        pcEndpointId: parsed.pcEndpointId,
        relayUrl: parsed.relayUrl,
        machineName: parsed.machineName,
      });
    }
    setError(null);
    return true;
  }, []);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (submitting) return;
      const cleaned = normalizePairCode(code);
      if (!cleaned) {
        setError(t("pair.errEmpty"));
        return;
      }
      if (hosted && !effectiveTarget?.pcEndpointId) {
        setError(t("pair.errNoPcId"));
        return;
      }
      setSubmitting(true);
      setError(null);
      try {
        await onPair(cleaned, deviceName.trim() || defaultDeviceName(), effectiveTarget);
      } catch (err) {
        if (err instanceof PairError && err.kind === "rateLimited") {
          setError(t("pair.errRateLimited"));
        } else if (err instanceof PairError && err.kind === "network") {
          setError(t("pair.errNetwork"));
        } else {
          setError(t("pair.errInvalid"));
        }
      } finally {
        setSubmitting(false);
      }
    },
    [code, deviceName, effectiveTarget, hosted, onPair, submitting, t],
  );

  if (autoPairing) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center bg-[var(--velox-canvas)] text-[var(--velox-ink)] px-6 velox-safe-top velox-safe-bottom">
        <div className="w-full max-w-sm rounded-3xl bg-[var(--velox-surface)] border border-[var(--velox-border)] p-8 text-center">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] flex items-center justify-center">
            <VeloxLogo className="w-10 h-10" />
          </div>
          <h1 className="mt-5 text-[20px] font-semibold text-[var(--velox-ink)]">
            {t("pair.autoPairing")}
          </h1>
          <p className="mt-2 text-[15px] text-[var(--velox-ink-secondary)]">
            {t("pair.subtitle")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-[var(--velox-canvas)] text-[var(--velox-ink)] velox-mobile-scroll velox-safe-top velox-safe-bottom">
      <div className="flex items-center justify-end px-4 pt-3">
        <button
          type="button"
          onClick={toggleMobileLocale}
          aria-label={t("conn.language")}
          className="velox-tap min-w-[44px] h-[44px] px-3 rounded-xl bg-[var(--velox-surface)] border border-[var(--velox-border)] text-[14px] font-semibold text-[var(--velox-ink-secondary)] flex items-center gap-1.5 cursor-pointer"
        >
          <Globe className="w-4 h-4" />
          <span>{locale.toUpperCase()}</span>
        </button>
      </div>

      <main className="flex-1 w-full max-w-md mx-auto px-5 pt-2 pb-8 flex flex-col justify-center">
        {/* Brand header */}
        <div className="flex flex-col items-center text-center">
          <div className="w-16 h-16 rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border-strong)] flex items-center justify-center">
            <VeloxLogo className="w-10 h-10" />
          </div>
          <h1 className="mt-4 text-[24px] font-semibold tracking-[-0.02em] text-[var(--velox-ink)]">
            {t("pair.title")}
          </h1>
          <p className="mt-1.5 text-[15px] text-[var(--velox-ink-secondary)]">
            {t("pair.subtitle")}
          </p>
        </div>

        {/* Expired token notice */}
        {authExpired && (
          <div className="mt-5 rounded-2xl bg-amber-500/15 border border-amber-500/35 px-4 py-3 text-[15px] text-[var(--velox-warning-text)] flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{t("pair.authExpiredBanner")}</span>
          </div>
        )}

        {/* 3-step pairing guide */}
        <section className="mt-5 rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border)] p-4">
          <ol className="space-y-3 text-[15px] text-[var(--velox-ink-secondary)]">
            {[t("pair.step1"), t("pair.step2"), t("pair.step3")].map((step, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-[var(--velox-accent)]/18 border border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)] text-[13px] font-semibold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                  {i + 1}
                </span>
                <span className="leading-snug text-[var(--velox-ink)]">{step}</span>
              </li>
            ))}
          </ol>
        </section>

        {/* Manual code entry form */}
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="velox-pair-code"
              className="block text-[15px] font-medium text-[var(--velox-ink-secondary)] mb-1.5"
            >
              {t("pair.codeLabel")}
            </label>
            <div className="relative">
              <KeyRound className="w-5 h-5 text-[var(--velox-ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="velox-pair-code"
                type="text"
                inputMode="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={12}
                value={code}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text");
                  if (tryApplyLink(pasted)) {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  if (!tryApplyLink(e.target.value)) {
                    setCode(e.target.value.toUpperCase());
                    if (error) setError(null);
                  }
                }}
                placeholder={t("pair.codePlaceholder")}
                className="w-full h-[52px] pl-11 pr-4 rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border-strong)] font-mono text-[20px] tracking-[0.18em] uppercase text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]"
              />
            </div>
            {effectiveTarget?.pcEndpointId ? (
              <div className="mt-1.5 flex items-center gap-1.5 text-[13px] text-[var(--velox-success-text)]">
                <Link2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {effectiveTarget.machineName
                    ? t("pair.linkDetected", { machine: effectiveTarget.machineName })
                    : t("pair.linkDetectedGeneric")}
                </span>
              </div>
            ) : hosted ? (
              <p className="mt-1.5 text-[13px] text-[var(--velox-ink-soft)]">
                {t("pair.remoteNeedsLink")}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="velox-device-name"
              className="block text-[15px] font-medium text-[var(--velox-ink-secondary)] mb-1.5"
            >
              {t("pair.deviceLabel")}
            </label>
            <div className="relative">
              <Smartphone className="w-5 h-5 text-[var(--velox-ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="velox-device-name"
                type="text"
                maxLength={40}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder={t("pair.devicePlaceholder")}
                className="w-full h-[48px] pl-11 pr-4 rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border)] text-[16px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]"
              />
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/15 border border-rose-500/35 px-3.5 py-2.5 text-[15px] text-[var(--velox-danger-text)] flex items-start gap-2"
            >
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !normalizePairCode(code)}
            className="velox-tap w-full min-h-[52px] rounded-2xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[16px] disabled:opacity-40 cursor-pointer"
          >
            {submitting ? t("pair.submitting") : t("pair.submit")}
          </button>
        </form>
      </main>
    </div>
  );
});
