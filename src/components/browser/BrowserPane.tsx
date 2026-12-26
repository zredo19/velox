import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  MousePointerClick,
  RotateCw,
  Send,
  X,
} from "lucide-react";
import { useT } from "../../i18n";
import { browserApi, type PageAction } from "../../lib/browserApi";
import { clampPaneWidth, DEFAULT_PANE_WIDTH } from "../../lib/browserLayout";
import {
  buildBrowserPrompt,
  createNonce,
  describeSource,
  MAX_NOTE,
  MAX_PICKS,
  type BrowserPick,
} from "../../lib/browserPrompt";
import { findLastLocalUrlInBytes, normalizeAddress } from "../../lib/browserUrl";
import { getErrorMessage } from "../../lib/errors";
import { veloxApi } from "../../lib/tauri";
import type { SessionRecord } from "../../types/ipc";
import { IconButton } from "../ui";
import { useNativePage } from "./useNativePage";

const WIDTH_KEY = "velox.browser.width";

export interface BrowserPaneProps {
  /** The session this browser belongs to: it receives the picked elements. */
  session: SessionRecord;
  /** Another tab or view is on screen: keep the page, frozen, and show nothing. */
  hidden: boolean;
  onClose: () => void;
  onToast: (message: string, durationMs?: number) => void;
}

export function BrowserPane({ session, hidden, onClose, onToast }: BrowserPaneProps) {
  const t = useT();
  const asideRef = useRef<HTMLElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const { isOpen, state, notice, dismissNotice, open } = useNativePage(hostRef, hidden);

  const [width, setWidth] = useState(
    () => Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_PANE_WIDTH,
  );
  /** What is being typed; null shows the page's own address. */
  const [draft, setDraft] = useState<string | null>(null);
  const [detected, setDetected] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [picks, setPicks] = useState<BrowserPick[]>([]);
  const [sending, setSending] = useState(false);

  const kind = session.activeAgent ?? session.agentKind;
  const asleep = session.status === "sleeping" || session.status === "exited";
  const cannotSend = asleep
    ? t("browser.send.asleep", { title: session.title })
    : kind === "shell"
      ? t("browser.send.shell", { title: session.title })
      : null;

  const fail = useCallback((err: unknown) => setError(getErrorMessage(err, String(err))), []);

  // Offer the dev server this terminal printed last. Read once per visit to the start page.
  useEffect(() => {
    if (isOpen || hidden) return;
    let stale = false;
    veloxApi
      .getScrollback(session.id)
      .then((chunk) => {
        if (!stale) setDetected(findLastLocalUrlInBytes(chunk.data));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [hidden, isOpen, session.id]);

  // Floating inboxes and toasts stay left of the page, which would cover them.
  useEffect(() => {
    const el = asideRef.current;
    if (hidden || !el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--velox-right-dock", `${el.offsetWidth}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--velox-right-dock");
    };
  }, [hidden]);

  const visit = useCallback(
    async (address: string) => {
      const url = normalizeAddress(address);
      if (!url) {
        setError(t("browser.address.invalid"));
        return;
      }
      setError(null);
      setStarting(true);
      try {
        await open(url);
        setDraft(null);
      } catch (err) {
        fail(err);
      } finally {
        setStarting(false);
      }
    },
    [fail, open, t],
  );

  const act = (action: PageAction) => void browserApi.act(action).catch(fail);

  const startPick = async () => {
    setError(null);
    setPicking(true);
    try {
      const element = await browserApi.pick();
      if (element) {
        setPicks((prev) =>
          [...prev, { id: crypto.randomUUID(), element, note: "" }].slice(0, MAX_PICKS),
        );
      }
    } catch (err) {
      fail(err);
    } finally {
      setPicking(false);
    }
  };

  useEffect(() => {
    if (!picking) return;
    const cancel = () => void browserApi.cancelPick().catch(() => {});
    if (hidden) {
      cancel();
      return;
    }
    // Esc on the page is handled there; this is for when Velox has the keyboard.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [hidden, picking]);

  const lastPickId = picks[picks.length - 1]?.id;
  useEffect(() => {
    if (lastPickId) noteRef.current?.focus();
  }, [lastPickId]);

  const send = async () => {
    if (cannotSend || sending || picks.length === 0) return;
    setSending(true);
    setError(null);
    try {
      await browserApi.sendPrompt(session.id, buildBrowserPrompt(picks, createNonce()));
      setPicks([]);
      onToast(t("browser.sent", { title: session.title }));
    } catch (err) {
      fail(err);
    } finally {
      setSending(false);
    }
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const aside = asideRef.current;
    if (e.button !== 0 || !aside) return;
    e.preventDefault();
    const handle = e.currentTarget;
    // Captured, so the drag goes on while the pointer is over the native page.
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startWidth = aside.offsetWidth;
    const terminal = aside.previousElementSibling as HTMLElement | null;
    const available = startWidth + (terminal?.offsetWidth ?? 0);
    let next = startWidth;
    const onMove = (ev: PointerEvent) => {
      next = clampPaneWidth(startWidth + startX - ev.clientX, available);
      setWidth(next);
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      localStorage.setItem(WIDTH_KEY, String(next));
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  };

  const full = picks.length >= MAX_PICKS;
  const noticeUrl = notice ? normalizeAddress(notice.url) : null;

  return (
    <aside
      ref={asideRef}
      aria-label={t("browser.title")}
      className={
        hidden
          ? "hidden"
          : "relative z-20 max-w-[65vw] shrink-0 h-full bg-[var(--velox-surface)] border-l border-[var(--velox-border)] flex flex-col overflow-hidden"
      }
      style={{ width }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("browser.resize")}
        onPointerDown={startResize}
        className="absolute left-0 inset-y-0 w-1.5 z-10 cursor-col-resize touch-none hover:bg-[var(--velox-accent)]/40 active:bg-[var(--velox-accent)]/60 transition-colors"
      />

      <form
        className="pl-2.5 pr-1.5 py-1.5 border-b border-[var(--velox-border-subtle)] flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          void visit(draft ?? state?.url ?? "");
        }}
      >
        <IconButton
          size="sm"
          label={t("browser.back")}
          disabled={!state?.canGoBack}
          onClick={() => act("back")}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </IconButton>
        <IconButton
          size="sm"
          label={t("browser.forward")}
          disabled={!state?.canGoForward}
          onClick={() => act("forward")}
        >
          <ArrowRight className="w-3.5 h-3.5" />
        </IconButton>
        <IconButton
          size="sm"
          label={state?.loading ? t("browser.stop") : t("browser.reload")}
          disabled={!isOpen}
          onClick={() => act(state?.loading ? "stop" : "reload")}
        >
          {state?.loading ? <X className="w-3.5 h-3.5" /> : <RotateCw className="w-3.5 h-3.5" />}
        </IconButton>
        <input
          type="text"
          spellCheck={false}
          autoComplete="off"
          aria-label={t("browser.address")}
          placeholder={t("browser.address.placeholder")}
          title={state?.title || undefined}
          value={draft ?? state?.url ?? ""}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Escape") setDraft(null);
          }}
          className="flex-1 min-w-0 h-[var(--velox-control-sm)] px-2 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] focus:border-[var(--velox-accent)]/60 outline-none text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)]"
        />
        <button
          type="button"
          disabled={!isOpen || (full && !picking)}
          aria-pressed={picking}
          title={
            full && !picking
              ? t("browser.pick.full", { count: MAX_PICKS })
              : t("browser.pick.tooltip")
          }
          onClick={() => {
            if (picking) void browserApi.cancelPick().catch(fail);
            else void startPick();
          }}
          className={`h-[var(--velox-control-sm)] px-2 shrink-0 inline-flex items-center gap-1.5 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            picking
              ? "bg-[var(--velox-accent)] text-[var(--velox-accent-fg)]"
              : "text-[var(--velox-accent-soft)] hover:bg-[var(--velox-accent)]/14"
          }`}
        >
          <MousePointerClick className="w-3.5 h-3.5" />
          {picking ? t("browser.pick.cancel") : t("browser.pick")}
        </button>
        <IconButton
          size="sm"
          label={t("browser.external")}
          disabled={!state?.url}
          onClick={() => state && void browserApi.openExternal(state.url).catch(fail)}
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </IconButton>
        <IconButton size="sm" label={t("browser.close")} onClick={onClose}>
          <X className="w-3.5 h-3.5" />
        </IconButton>
      </form>

      {error && (
        <div
          role="alert"
          className="px-3 py-1.5 flex items-center gap-2 border-b border-[var(--velox-danger-border)] bg-[var(--velox-danger-bg)] text-[length:var(--velox-text-sm)] text-[var(--velox-danger-text)]"
        >
          <span className="flex-1 min-w-0 break-words">{error}</span>
          <IconButton size="sm" label={t("browser.notice.dismiss")} onClick={() => setError(null)}>
            <X className="w-3.5 h-3.5" />
          </IconButton>
        </div>
      )}

      {picking && (
        <div
          role="status"
          className="px-3 py-1.5 border-b border-[var(--velox-border-subtle)] bg-[var(--velox-accent)]/[0.09] text-[length:var(--velox-text-sm)] text-[var(--velox-ink)]"
        >
          {t("browser.pick.hint")}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="px-3 py-1.5 flex items-center gap-2 border-b border-[var(--velox-border-subtle)] text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)]"
        >
          <span className="flex-1 min-w-0">
            {t(`browser.notice.${notice.kind}`)}
            <span className="block truncate font-mono text-[11px]" title={notice.url}>
              {notice.url}
            </span>
          </span>
          {noticeUrl && notice.kind === "popup" && (
            <NoticeButton label={t("browser.notice.openHere")} onClick={() => void visit(noticeUrl)} />
          )}
          {noticeUrl && (
            <NoticeButton
              label={t("browser.notice.openExternal")}
              onClick={() => {
                dismissNotice();
                void browserApi.openExternal(noticeUrl).catch(fail);
              }}
            />
          )}
          <IconButton size="sm" label={t("browser.notice.dismiss")} onClick={dismissNotice}>
            <X className="w-3.5 h-3.5" />
          </IconButton>
        </div>
      )}

      {/* The margins leave the window's own resize border free: the native page would cover it. */}
      <div className="relative flex-1 min-h-0">
        <div ref={hostRef} className="absolute left-1.5 right-1.5 top-0 bottom-1.5" />
        {!isOpen && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <AppWindow className="w-6 h-6 text-[var(--velox-accent-soft)]" />
            <div className="space-y-1 max-w-[340px]">
              <p className="text-[14px] font-medium text-[var(--velox-ink)]">
                {t("browser.start.title")}
              </p>
              <p className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-muted)]">
                {t("browser.start.body")}
              </p>
            </div>
            {starting ? (
              <p role="status" className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)]">
                {t("browser.start.starting")}
              </p>
            ) : detected ? (
              <button
                type="button"
                onClick={() => void visit(detected)}
                className="max-w-full h-8 px-4 truncate rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[12px] font-semibold cursor-pointer"
              >
                {t("browser.start.detected", { url: detected })}
              </button>
            ) : (
              <p className="max-w-[340px] text-[length:var(--velox-text-sm)] text-[var(--velox-ink-muted)]">
                {t("browser.start.none")}
              </p>
            )}
          </div>
        )}
      </div>

      {picks.length > 0 && (
        <form
          className="max-h-[45%] shrink-0 flex flex-col border-t border-[var(--velox-border)]"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <ul className="min-h-0 overflow-y-auto p-2.5 space-y-2">
            {picks.map((pick, i) => {
              const source = describeSource(pick.element.source);
              const name = `<${pick.element.tag}>`;
              return (
                <li
                  key={pick.id}
                  className="p-2 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] space-y-1.5"
                >
                  <div className="flex items-center gap-2">
                    <span className="flex-1 min-w-0 truncate text-[length:var(--velox-text-sm)] text-[var(--velox-ink)]">
                      <code className="text-[var(--velox-accent-soft)]">{name}</code>{" "}
                      {pick.element.text}
                    </span>
                    <IconButton
                      size="sm"
                      label={t("browser.pick.remove", { element: name })}
                      onClick={() => setPicks((prev) => prev.filter((p) => p.id !== pick.id))}
                    >
                      <X className="w-3.5 h-3.5" />
                    </IconButton>
                  </div>
                  <p
                    className="truncate font-mono text-[11px] text-[var(--velox-ink-muted)]"
                    title={source ? `${pick.element.selector}\n${source}` : pick.element.selector}
                  >
                    {source ?? pick.element.selector}
                  </p>
                  <textarea
                    ref={i === picks.length - 1 ? noteRef : undefined}
                    rows={2}
                    maxLength={MAX_NOTE}
                    value={pick.note}
                    aria-label={t("browser.note.aria", { element: name })}
                    placeholder={t("browser.note.placeholder")}
                    onChange={(e) => {
                      const note = e.target.value;
                      setPicks((prev) => prev.map((p) => (p.id === pick.id ? { ...p, note } : p)));
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      void send();
                    }}
                    className="w-full resize-none px-2 py-1.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-surface)] border border-[var(--velox-border-subtle)] focus:border-[var(--velox-accent)]/60 outline-none text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)]"
                  />
                </li>
              );
            })}
          </ul>
          <div className="px-2.5 pb-2.5 flex items-center justify-end gap-2.5">
            {cannotSend && (
              <span className="flex-1 min-w-0 text-[11.5px] text-[var(--velox-warning-text)]">
                {cannotSend}
              </span>
            )}
            <button
              type="submit"
              disabled={Boolean(cannotSend) || sending}
              className="h-8 max-w-[70%] px-3 inline-flex items-center gap-1.5 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[12px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Send className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{t("browser.send", { title: session.title })}</span>
            </button>
          </div>
        </form>
      )}
    </aside>
  );
}

function NoticeButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 h-6 px-2 rounded-md border border-[var(--velox-border)] text-[11.5px] font-medium text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
    >
      {label}
    </button>
  );
}
