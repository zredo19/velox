import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignLeft,
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Disc3,
  ExternalLink,
  Heart,
  ListMusic,
  Loader2,
  LogOut,
  Music2,
  Pause,
  Play,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Smartphone,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useT } from "../i18n";
import { useAmbient } from "../lib/ambient";
import { hexToRgba, paletteBackdrop, readableAccent } from "../lib/albumPalette";
import { activeLineIndex, computeCenteredScrollTop, parseLrc } from "../lib/lyrics";
import {
  errorText,
  formatMs,
  spotifyApi,
  spotifyAvailable,
  type SpotifyCollection,
  type SpotifyLyrics,
  type SpotifyPage,
  type SpotifySearchResults,
  type SpotifyState,
  type SpotifyTrack,
} from "../lib/spotify";
import { accountUsable, desktopStep, problemOf } from "../lib/spotifyMode";
import {
  clearSpotifyError,
  spotifyAppLogin,
  spotifyCancelLogin,
  spotifyControl,
  spotifyFind,
  spotifyLogout,
  spotifyOpenApp,
  spotifyPlay,
  spotifyPosition,
  spotifyQuickLogin,
  spotifySeek,
  spotifySetVolume,
  useSpotify,
  useSpotifyNotice,
} from "../hooks/useSpotify";

import { SPOTIFY_GREEN, SpotifyGlyph } from "./icons/SpotifyGlyph";

/* ---- Paged lists, cached for the app's lifetime so reopening the panel is instant ---- */

interface PagedState<T> {
  items: T[];
  total: number;
  next: number | null;
  loading: boolean;
  error: string | null;
  fetchedAt: number;
}

const pageCache = new Map<string, PagedState<unknown>>();
const CACHE_MS = 10 * 60_000;

function usePaged<T>(key: string | null, fetcher: (offset: number) => Promise<SpotifyPage<T>>) {
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const [list, setList] = useState<PagedState<T> | null>(
    () => (key ? (pageCache.get(key) as PagedState<T> | undefined) : undefined) ?? null,
  );

  const load = useCallback(
    async (offset: number, base: T[]) => {
      if (!key) return;
      const loadingState: PagedState<T> = {
        items: base,
        total: 0,
        next: offset,
        loading: true,
        error: null,
        fetchedAt: Date.now(),
      };
      setList((prev) => ({ ...(prev ?? loadingState), loading: true, error: null }));
      try {
        const page = await fetcherRef.current(offset);
        const next: PagedState<T> = {
          items: [...base, ...page.items],
          total: page.total,
          next: page.nextOffset,
          loading: false,
          error: null,
          fetchedAt: Date.now(),
        };
        pageCache.set(key, next as PagedState<unknown>);
        setList(next);
      } catch (e) {
        setList((prev) => ({ ...(prev ?? loadingState), loading: false, error: errorText(e) }));
      }
    },
    [key],
  );

  useEffect(() => {
    if (!key) {
      setList(null);
      return;
    }
    const cached = pageCache.get(key) as PagedState<T> | undefined;
    if (cached && Date.now() - cached.fetchedAt < CACHE_MS) {
      setList(cached);
      return;
    }
    setList(null);
    void load(0, []);
  }, [key, load]);

  const loadMore = useCallback(() => {
    if (list && !list.loading && list.next !== null && !list.error) void load(list.next, list.items);
  }, [list, load]);

  const reload = useCallback(() => {
    if (key) pageCache.delete(key);
    void load(0, []);
  }, [key, load]);

  return { list, loadMore, reload };
}

/** Calls `onVisible` when the element scrolls into view (infinite lists). */
function Sentinel({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onVisible();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [onVisible]);
  return <div ref={ref} className="h-6" />;
}

function Cover({
  src,
  size,
  rounded = "rounded-md",
}: {
  src: string | null;
  size: number;
  rounded?: string;
}) {
  return src ? (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      draggable={false}
      className={`shrink-0 object-cover bg-[var(--velox-tint)] ${rounded}`}
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      className={`shrink-0 ${rounded} bg-[var(--velox-tint)] flex items-center justify-center text-[var(--velox-ink-faint)]`}
      style={{ width: size, height: size }}
    >
      <Disc3 className="w-5 h-5 opacity-60" />
    </span>
  );
}

function Bars({ color = SPOTIFY_GREEN }: { color?: string }) {
  return (
    <span className="flex items-end gap-[2px] h-3 w-3 shrink-0" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-[3px] h-full rounded-sm will-change-transform"
          style={{
            transformOrigin: "bottom",
            background: color,
            animation: `velox-eq 0.9s ${i * 0.18}s ease-in-out infinite alternate`,
          }}
        />
      ))}
    </span>
  );
}

/** Plain words for a `spotify:<code>` error. */
function useProblemText(): (raw: string) => string {
  const t = useT();
  return (raw) => {
    const { code, seconds } = problemOf(raw);
    return t(`spotify.problem.${code}`, { seconds: seconds ?? 60 });
  };
}

/** Neutral hint about what the Spotify app is doing. */
function NoticeLine() {
  const t = useT();
  const notice = useSpotifyNotice();
  if (!notice) return null;
  return (
    <div
      role="status"
      className="relative z-10 w-full flex items-center gap-2 text-left text-[11.5px] text-[var(--velox-ink-secondary)] bg-[var(--velox-canvas)]/55 px-3.5 py-1.5 border-b border-[var(--velox-border-subtle)]/50"
    >
      {notice === "opening" && <Loader2 className="w-3 h-3 shrink-0 animate-spin" />}
      <span>{t(`spotify.notice.${notice}`)}</span>
    </div>
  );
}

/** Choose music without an account: search in the Spotify app, or play a pasted link. */
function DesktopFinder() {
  const t = useT();
  const [text, setText] = useState("");
  return (
    <form
      className="relative w-full"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void spotifyFind(text);
      }}
    >
      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t("spotify.finder.placeholder")}
        aria-label={t("spotify.finder.placeholder")}
        spellCheck={false}
        className="w-full h-8 pl-8 pr-9 rounded-full bg-[var(--velox-canvas)]/70 border border-[var(--velox-border)] text-[12.5px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] focus:outline-none focus:border-[var(--velox-border-strong)]"
      />
      <button
        type="submit"
        disabled={!text.trim()}
        title={t("spotify.finder.go")}
        aria-label={t("spotify.finder.go")}
        className="absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 flex items-center justify-center rounded-full text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer disabled:opacity-40 disabled:cursor-default"
      >
        <ExternalLink className="w-3.5 h-3.5" />
      </button>
    </form>
  );
}

/* ---- Advanced optional custom Spotify Developer App disclosure ---- */

const REDIRECT_URI = "http://127.0.0.1:8898/login";

function CustomAppDisclosure({ sp }: { sp: SpotifyState }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void spotifyApi
      .appClientId()
      .then((id) => {
        if (alive && id) setClientId((cur) => cur || id);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open]);

  const valid = /^[0-9a-fA-F]{32}$/.test(clientId.trim());
  const copy = () => {
    void navigator.clipboard.writeText(REDIRECT_URI).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="w-full pt-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-center gap-1 text-[11px] text-[var(--velox-ink-faint)] hover:text-[var(--velox-ink-secondary)] transition-colors cursor-pointer"
      >
        <span>{t("spotify.connect.advancedToggle")}</span>
        <ChevronDown
          className={`w-3 h-3 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="mt-2.5 p-3 rounded-xl bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] text-left space-y-2.5">
          <div className="text-[11px] text-[var(--velox-ink-muted)] leading-relaxed">
            {t("spotify.connect.advancedHint")}
          </div>
          <ol className="space-y-1.5 text-[11px] text-[var(--velox-ink-secondary)] leading-relaxed">
            <li>
              1. {t("spotify.connect.step1Open")}{" "}
              <button
                type="button"
                onClick={() => void spotifyApi.openDashboard().catch(() => {})}
                className="inline-flex items-center gap-0.5 font-medium text-[var(--velox-ink)] underline cursor-pointer"
              >
                {t("spotify.connect.step1Link")} <ExternalLink className="w-2.5 h-2.5" />
              </button>{" "}
              {t("spotify.connect.step1Tail")}
            </li>
            <li>
              2. {t("spotify.connect.step2")}
              <button
                type="button"
                onClick={copy}
                title={copied ? t("spotify.connect.copied") : t("spotify.connect.copy")}
                className="mt-1 w-full flex items-center gap-2 px-2 py-1 rounded-md bg-[var(--velox-hover)] font-mono text-[10.5px] text-[var(--velox-ink)] cursor-pointer"
              >
                <span className="truncate flex-1 text-left">{REDIRECT_URI}</span>
                {copied ? <Check className="w-3 h-3 text-[var(--velox-success-text)]" /> : <Copy className="w-3 h-3" />}
              </button>
            </li>
            <li>3. {t("spotify.connect.step3")}</li>
            <li>4. {t("spotify.connect.step4")}</li>
          </ol>

          <div className="flex gap-1.5">
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder={t("spotify.connect.clientIdPlaceholder")}
              spellCheck={false}
              className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[var(--velox-hover)] text-[11.5px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none border border-transparent focus:border-[var(--velox-border-strong)]"
            />
            <button
              type="button"
              disabled={!valid || sp.loggingIn}
              onClick={() => void spotifyAppLogin(clientId.trim())}
              className="h-8 px-3 shrink-0 rounded-lg text-[11.5px] font-semibold text-black hover:brightness-110 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: SPOTIFY_GREEN }}
            >
              {t("spotify.connect.connectApp")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---- Zero-friction instant welcome / 1-click connect view ---- */

function InstantConnectView({ sp }: { sp: SpotifyState }) {
  const t = useT();
  const installed = desktopStep(sp) !== "missing";
  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center text-center px-6 py-7 gap-4 whitespace-normal">
      <div className="relative flex items-center justify-center">
        <div
          className="absolute -inset-4 rounded-full blur-2xl opacity-25 pointer-events-none"
          style={{ background: SPOTIFY_GREEN }}
        />
        <SpotifyGlyph className="relative w-12 h-12 drop-shadow-md" />
      </div>

      <div className="space-y-1.5 max-w-[300px]">
        <div className="text-[15.5px] font-semibold tracking-[-0.01em] text-[var(--velox-ink)]">
          {t("spotify.connect.title")}
        </div>
        <div className="text-[12px] text-[var(--velox-ink-muted)] leading-relaxed">
          {t(installed ? "spotify.connect.subtitle" : "spotify.connect.subtitleMissing")}
        </div>
      </div>

      {sp.loggingIn ? (
        <div className="w-full max-w-[260px] space-y-2 py-1">
          <div className="flex items-center justify-center gap-2 text-[12.5px] text-[var(--velox-ink-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: SPOTIFY_GREEN }} />
            <span>{t("spotify.connect.waiting")}</span>
          </div>
          <button
            type="button"
            onClick={spotifyCancelLogin}
            className="text-[12px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] underline cursor-pointer"
          >
            {t("spotify.connect.cancel")}
          </button>
        </div>
      ) : (
        <div className="w-full max-w-[260px] flex flex-col gap-2">
          {installed && (
            <button
              type="button"
              onClick={() => void spotifyOpenApp()}
              className="h-10 px-5 rounded-full text-[13px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer shadow-sm"
              style={{ background: SPOTIFY_GREEN }}
            >
              {t("spotify.connect.openAndContinue")}
            </button>
          )}
          <button
            type="button"
            onClick={() => void spotifyQuickLogin()}
            className="h-9 px-4 rounded-full border border-[var(--velox-border-strong)] bg-[var(--velox-tint-subtle)] hover:bg-[var(--velox-hover)] text-[12px] font-medium text-[var(--velox-ink)] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            {t("spotify.connect.button")}
          </button>
        </div>
      )}

      {installed && (
        <div className="w-full max-w-[300px]">
          <DesktopFinder />
        </div>
      )}
      <NoticeLine />
      {sp.error && <ErrorLine text={sp.error} />}

      <div className="text-[11px] text-[var(--velox-ink-faint)] max-w-[280px] leading-snug">
        {t("spotify.connect.liveHint")}
      </div>

      <div className="w-full max-w-[320px] pt-1">
        <CustomAppDisclosure sp={sp} />
      </div>
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  const t = useT();
  const problemText = useProblemText();
  return (
    <button
      type="button"
      onClick={clearSpotifyError}
      title={t("spotify.footer.dismissError")}
      className="relative z-10 w-full text-left text-[11.5px] text-[var(--velox-danger-text)] bg-[var(--velox-canvas)]/55 px-3.5 py-1.5 border-b border-[var(--velox-border-subtle)]/50 cursor-pointer"
    >
      {problemText(text)}
    </button>
  );
}

/* ---- Theme mode & smooth album-palette backdrop ---- */

function readColorMode(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.getAttribute("data-color-mode") === "light" ? "light" : "dark";
}

function useColorMode(): "dark" | "light" {
  const [mode, setMode] = useState<"dark" | "light">(readColorMode);
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setMode(readColorMode());
    const mo = new MutationObserver(sync);
    mo.observe(root, { attributes: true, attributeFilter: ["data-color-mode"] });
    return () => mo.disconnect();
  }, []);
  return mode;
}

/** Crossfades between album-art gradients smoothly when the playing track changes. */
const PaletteBackdrop = memo(function PaletteBackdrop({
  background,
}: {
  background: string | null;
}) {
  const [layers, setLayers] = useState<[string | null, string | null]>([background, null]);
  const [front, setFront] = useState<0 | 1>(0);
  const currentRef = useRef<string | null>(background);

  useEffect(() => {
    if (background === currentRef.current) return;
    currentRef.current = background;
    setFront((prev) => {
      const next: 0 | 1 = prev === 0 ? 1 : 0;
      setLayers((ls) => (next === 0 ? [background, ls[1]] : [ls[0], background]));
      return next;
    });
  }, [background]);

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {layers.map((bg, i) => (
        <div
          key={i}
          className="absolute inset-0 transition-opacity duration-700 ease-out"
          style={{
            backgroundImage: bg ?? undefined,
            opacity: front === i && bg ? 1 : 0,
          }}
        />
      ))}
    </div>
  );
});

/* ---- Now playing with draggable scrub bar & mute toggle ---- */

const Progress = memo(function Progress({ sp, accent }: { sp: SpotifyState; accent: string }) {
  const t = useT();
  const [, tick] = useState(0);
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!sp.playing || draggingMs !== null) return;
    const id = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [sp.playing, draggingMs]);

  const duration = sp.track?.durationMs ?? 0;
  const pos = draggingMs ?? spotifyPosition(sp);
  const pct = duration > 0 ? Math.max(0, Math.min(100, (pos / duration) * 100)) : 0;

  const clientXToMs = (clientX: number): number => {
    const el = barRef.current;
    if (!el || duration <= 0) return 0;
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return 0;
    return Math.round(Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * duration);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingMs(clientXToMs(e.clientX));
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingMs === null) return;
    setDraggingMs(clientXToMs(e.clientX));
  };

  const commitDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingMs === null) return;
    const target = clientXToMs(e.clientX);
    setDraggingMs(null);
    spotifySeek(target);
  };

  return (
    <div className="flex items-center gap-2 text-[10.5px] font-mono tabular-nums text-[var(--velox-ink-muted)] select-none">
      <span className="w-8 text-right">{formatMs(pos)}</span>
      <div
        ref={barRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={commitDrag}
        onPointerCancel={() => setDraggingMs(null)}
        className="group relative flex-1 h-4 flex items-center cursor-pointer touch-none"
        role="slider"
        aria-label={t("spotify.nowPlaying.positionAria")}
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={Math.round(pos)}
      >
        <div
          className={`w-full rounded-full bg-[var(--velox-border-strong)]/80 overflow-hidden transition-[height] duration-150 ${
            draggingMs !== null ? "h-[5px]" : "h-[3.5px] group-hover:h-[5px]"
          }`}
        >
          <div
            className="h-full rounded-full transition-[background-color] duration-500 ease-out"
            style={{ width: `${pct}%`, backgroundColor: accent }}
          />
        </div>
        {duration > 0 && (
          <span
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full shadow-sm transition-transform duration-150 ${
              draggingMs !== null ? "scale-110" : "scale-0 group-hover:scale-100"
            }`}
            style={{ left: `${pct}%`, backgroundColor: accent }}
          />
        )}
      </div>
      <span className="w-8">{formatMs(duration)}</span>
    </div>
  );
});

function NowPlaying({
  sp,
  accent,
  expanded,
}: {
  sp: SpotifyState;
  accent: string;
  expanded: boolean;
}) {
  const t = useT();
  const lastNonZeroVolRef = useRef(0.6);
  if (sp.volume > 0.01) lastNonZeroVolRef.current = sp.volume;

  const isSmtc = sp.source === "smtc";
  /** Velox can take over what plays elsewhere. */
  const canPlayHere = accountUsable(sp) && (sp.webMode || sp.connected);
  const VolumeIcon = sp.volume === 0 ? VolumeX : sp.volume < 0.5 ? Volume1 : Volume2;
  const iconBtn =
    "h-8 w-8 flex items-center justify-center rounded-full text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]/80 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default";

  const toggleMute = () => {
    spotifySetVolume(sp.volume > 0 ? 0 : lastNonZeroVolRef.current);
  };

  if (!sp.track) {
    return (
      <div className="relative z-10 px-4 py-3.5 border-b border-[var(--velox-border-subtle)]/70 flex items-center gap-3">
        <span className="h-12 w-12 shrink-0 rounded-xl bg-[var(--velox-tint)] flex items-center justify-center">
          <SpotifyGlyph className="w-6 h-6" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-[var(--velox-ink)]">
            {sp.connecting ? t("spotify.nowPlaying.connecting") : t("spotify.nowPlaying.nothing")}
          </div>
          {canPlayHere ? (
            <button
              type="button"
              onClick={() => void spotifyControl("here")}
              className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] cursor-pointer"
            >
              <Smartphone className="w-3 h-3" />
              {t("spotify.nowPlaying.transferHere")}
            </button>
          ) : desktopStep(sp) === "missing" ? null : (
            <button
              type="button"
              onClick={() => void spotifyOpenApp()}
              className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              {t("spotify.connect.openDesktop")}
            </button>
          )}
        </div>
      </div>
    );
  }

  const coverSize = expanded ? 76 : 64;
  const metaLine = sp.track.album ? `${sp.track.artists} · ${sp.track.album}` : sp.track.artists;

  return (
    <div className="relative z-10 px-4 pt-3.5 pb-3 border-b border-[var(--velox-border-subtle)]/55 space-y-2.5">
      <div className="flex items-center gap-3.5">
        <div
          className="shrink-0 rounded-xl ring-1 ring-black/15 dark:ring-white/12 overflow-hidden transition-shadow duration-700"
          style={{
            boxShadow: `0 10px 24px -8px ${hexToRgba(accent, 0.35)}, 0 4px 12px -4px rgba(0,0,0,0.45)`,
          }}
        >
          <Cover src={sp.track.image} size={coverSize} rounded="rounded-xl" />
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div
            className={`font-semibold tracking-[-0.01em] text-[var(--velox-ink)] truncate ${
              expanded ? "text-[15.5px]" : "text-[14px]"
            }`}
            title={sp.track.name}
          >
            {sp.track.name}
          </div>
          <div
            className="text-[12px] text-[var(--velox-ink-secondary)] truncate"
            title={metaLine}
          >
            {metaLine}
          </div>
          {isSmtc && sp.sourceName && (
            <div className="pt-0.5 flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--velox-canvas)]/45 border border-[var(--velox-border-subtle)] text-[10.5px] text-[var(--velox-ink-secondary)]">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${sp.playing ? "animate-pulse" : ""}`}
                  style={{ background: SPOTIFY_GREEN }}
                />
                {t("spotify.nowPlaying.syncedWith", { source: sp.sourceName })}
              </span>
            </div>
          )}
        </div>
      </div>

      <Progress sp={sp} accent={accent} />

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => void spotifyControl(sp.shuffle ? "shuffle_off" : "shuffle_on")}
          title={sp.shuffle ? t("spotify.nowPlaying.shuffleOn") : t("spotify.nowPlaying.shuffle")}
          aria-pressed={sp.shuffle}
          className={iconBtn}
          style={sp.shuffle ? { color: accent } : undefined}
        >
          <Shuffle className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void spotifyControl("prev")}
          title={t("spotify.nowPlaying.prev")}
          aria-label={t("spotify.nowPlaying.prev")}
          className={iconBtn}
        >
          <SkipBack className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => void spotifyControl("toggle")}
          title={sp.playing ? t("spotify.nowPlaying.pause") : t("spotify.nowPlaying.play")}
          aria-label={sp.playing ? t("spotify.nowPlaying.pause") : t("spotify.nowPlaying.play")}
          className="h-9 w-9 flex items-center justify-center rounded-full bg-[var(--velox-ink)] text-[var(--velox-surface)] hover:scale-105 active:scale-95 transition-transform shadow-md cursor-pointer"
        >
          {sp.playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>
        <button
          type="button"
          onClick={() => void spotifyControl("next")}
          title={t("spotify.nowPlaying.next")}
          aria-label={t("spotify.nowPlaying.next")}
          className={iconBtn}
        >
          <SkipForward className="w-4 h-4" />
        </button>

        {isSmtc ? (
          <div className="flex-1 flex items-center justify-end gap-1.5 pl-2">
            {canPlayHere ? (
              <button
                type="button"
                onClick={() => void spotifyControl("here")}
                title={t("spotify.nowPlaying.transferHere")}
                className="h-7 px-2.5 rounded-full bg-[var(--velox-canvas)]/45 hover:bg-[var(--velox-hover)] border border-[var(--velox-border-subtle)] text-[11px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] flex items-center gap-1 transition-colors cursor-pointer"
              >
                <Smartphone className="w-3 h-3" />
                <span className="truncate max-w-[110px]">{t("spotify.nowPlaying.transferHere")}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void spotifyOpenApp()}
                title={t("spotify.connect.openDesktop")}
                className="h-7 px-2.5 rounded-full bg-[var(--velox-canvas)]/45 hover:bg-[var(--velox-hover)] border border-[var(--velox-border-subtle)] text-[11px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] flex items-center gap-1 transition-colors cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" />
                <span>{t("spotify.connect.openDesktop")}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center gap-1.5 pl-2">
            <button
              type="button"
              onClick={toggleMute}
              title={sp.volume === 0 ? t("spotify.nowPlaying.unmute") : t("spotify.nowPlaying.mute")}
              aria-label={sp.volume === 0 ? t("spotify.nowPlaying.unmute") : t("spotify.nowPlaying.mute")}
              className="h-6 w-6 shrink-0 flex items-center justify-center rounded-full text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]/80 transition-colors cursor-pointer"
            >
              <VolumeIcon className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={sp.volume}
              onChange={(e) => spotifySetVolume(Number(e.target.value))}
              aria-label={t("spotify.nowPlaying.volumeAria")}
              className="flex-1 min-w-0 cursor-pointer"
              style={{ accentColor: accent }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/* ---- Lists ---- */

const TrackRow = memo(function TrackRow({
  track,
  current,
  playing,
  onPlay,
}: {
  track: SpotifyTrack;
  current: boolean;
  playing: boolean;
  onPlay: (track: SpotifyTrack) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPlay(track)}
      className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
        current ? "bg-[var(--velox-active)]/85" : "hover:bg-[var(--velox-hover)]/75"
      }`}
    >
      <Cover src={track.image} size={36} />
      <span className="min-w-0 flex-1">
        <span
          className="block text-[12.5px] font-medium truncate"
          style={{ color: current ? SPOTIFY_GREEN : "var(--velox-ink)" }}
        >
          {track.name}
        </span>
        <span className="block text-[11px] text-[var(--velox-ink-muted)] truncate">{track.artists}</span>
      </span>
      {current && playing ? (
        <Bars />
      ) : (
        <span className="text-[10.5px] font-mono tabular-nums text-[var(--velox-ink-faint)]">
          {formatMs(track.durationMs)}
        </span>
      )}
    </button>
  );
});

function CollectionRow({ c, onOpen }: { c: SpotifyCollection; onOpen: (c: SpotifyCollection) => void }) {
  const t = useT();
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={() => onOpen(c)}
        className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left hover:bg-[var(--velox-hover)]/75 transition-colors cursor-pointer"
      >
        <Cover src={c.image} size={42} />
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] font-medium text-[var(--velox-ink)] truncate">{c.name}</span>
          <span className="block text-[11px] text-[var(--velox-ink-muted)] truncate">
            {c.kind === "album" ? t("spotify.list.album") : t("spotify.list.playlist")}
            {c.subtitle ? ` · ${c.subtitle}` : ""}
            {c.total ? ` · ${t("spotify.list.tracksCount", { count: c.total })}` : ""}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => void spotifyPlay(c.uri, null)}
        title={t("spotify.list.play")}
        className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 hidden group-hover:flex items-center justify-center rounded-full text-black shadow-md cursor-pointer hover:scale-105 transition-transform"
        style={{ background: SPOTIFY_GREEN }}
      >
        <Play className="w-3.5 h-3.5 ml-0.5" />
      </button>
    </div>
  );
}

function ListStatus({
  loading,
  error,
  empty,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  empty: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  const problemText = useProblemText();
  if (error)
    return (
      <div className="px-3 py-4 text-center text-[11.5px] text-[var(--velox-danger-text)] space-y-1.5">
        <div>{problemText(error)}</div>
        <button type="button" onClick={onRetry} className="underline cursor-pointer">
          {t("spotify.list.retry")}
        </button>
      </div>
    );
  if (loading)
    return (
      <div className="py-5 flex justify-center text-[var(--velox-ink-muted)]">
        <Loader2 className="w-4 h-4 animate-spin" />
      </div>
    );
  if (empty)
    return (
      <div className="px-3 py-6 text-center text-[12px] text-[var(--velox-ink-muted)]">
        {t("spotify.list.empty")}
      </div>
    );
  return null;
}

function PlayAllButtons({ contextUri }: { contextUri: string }) {
  const t = useT();
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => void spotifyPlay(contextUri, null)}
        title={t("spotify.list.play")}
        className="h-8 w-8 flex items-center justify-center rounded-full text-black hover:scale-105 active:scale-95 transition-transform cursor-pointer"
        style={{ background: SPOTIFY_GREEN }}
      >
        <Play className="w-3.5 h-3.5 ml-0.5" />
      </button>
      <button
        type="button"
        onClick={() => void spotifyPlay(contextUri, null, true)}
        title={t("spotify.list.playShuffle")}
        className="h-8 w-8 flex items-center justify-center rounded-full border border-[var(--velox-border-strong)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer"
      >
        <Shuffle className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

function TrackList({
  listKey,
  kind,
  id,
  contextUri,
  fallbackImage,
  sp,
}: {
  listKey: string;
  kind: "liked" | "playlist" | "album";
  id: string | null;
  contextUri: string;
  fallbackImage?: string | null;
  sp: SpotifyState;
}) {
  const { list, loadMore, reload } = usePaged<SpotifyTrack>(listKey, (offset) =>
    spotifyApi.tracks(kind, id, offset),
  );
  const onPlay = useCallback(
    (track: SpotifyTrack) => void spotifyPlay(contextUri, track.uri),
    [contextUri],
  );
  const currentUri = sp.track?.uri;
  return (
    <>
      {list?.items.map((item) => (
        <TrackRow
          key={item.uri}
          track={fallbackImage && !item.image ? { ...item, image: fallbackImage } : item}
          current={item.uri === currentUri}
          playing={sp.playing}
          onPlay={onPlay}
        />
      ))}
      <ListStatus
        loading={!list || list.loading}
        error={list?.error ?? null}
        empty={!!list && !list.loading && list.items.length === 0}
        onRetry={reload}
      />
      {list && list.next !== null && !list.loading && !list.error && <Sentinel onVisible={loadMore} />}
    </>
  );
}

function PlaylistsView({ onOpen }: { onOpen: (c: SpotifyCollection) => void }) {
  const { list, loadMore, reload } = usePaged<SpotifyCollection>("playlists", (offset) =>
    spotifyApi.playlists(offset),
  );
  return (
    <>
      {list?.items.map((c) => <CollectionRow key={c.id} c={c} onOpen={onOpen} />)}
      <ListStatus
        loading={!list || list.loading}
        error={list?.error ?? null}
        empty={!!list && !list.loading && list.items.length === 0}
        onRetry={reload}
      />
      {list && list.next !== null && !list.loading && !list.error && <Sentinel onVisible={loadMore} />}
    </>
  );
}

function SearchView({
  query,
  sp,
  onOpen,
}: {
  query: string;
  sp: SpotifyState;
  onOpen: (c: SpotifyCollection) => void;
}) {
  const t = useT();
  const [results, setResults] = useState<SpotifySearchResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      spotifyApi
        .search(query)
        .then((r) => {
          if (cancelled) return;
          setResults(r);
          setError(null);
        })
        .catch((e) => !cancelled && setError(errorText(e)))
        .finally(() => !cancelled && setLoading(false));
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, attempt]);

  const onPlayTrack = useCallback((track: SpotifyTrack) => void spotifyPlay(null, track.uri), []);
  const heading = "px-2 pt-2.5 pb-1 text-[11px] font-medium text-[var(--velox-ink-muted)]";

  if (error) return <ListStatus loading={false} error={error} empty={false} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!results) return <ListStatus loading empty={false} error={null} onRetry={() => {}} />;
  const empty = !results.tracks.length && !results.playlists.length && !results.albums.length;
  return (
    <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
      {empty && <ListStatus loading={false} error={null} empty onRetry={() => {}} />}
      {results.tracks.length > 0 && <div className={heading}>{t("spotify.search.tracks")}</div>}
      {results.tracks.map((item) => (
        <TrackRow
          key={item.uri}
          track={item}
          current={item.uri === sp.track?.uri}
          playing={sp.playing}
          onPlay={onPlayTrack}
        />
      ))}
      {results.playlists.length > 0 && <div className={heading}>{t("spotify.search.playlists")}</div>}
      {results.playlists.map((c) => <CollectionRow key={c.id} c={c} onOpen={onOpen} />)}
      {results.albums.length > 0 && <div className={heading}>{t("spotify.search.albums")}</div>}
      {results.albums.map((c) => <CollectionRow key={c.id} c={c} onOpen={onOpen} />)}
    </div>
  );
}

/* ---- Synchronized lyrics stage (LRCLIB) ---- */

const lyricsCache = new Map<string, SpotifyLyrics>();
const MANUAL_SCROLL_PAUSE_MS = 5000;
const LYRICS_FADE_MASK =
  "linear-gradient(to bottom, transparent 0%, black 11%, black 85%, transparent 100%)";

function trackLyricsKey(track: NonNullable<SpotifyState["track"]>): string {
  return `${track.uri}\0${track.artists}\0${track.name}\0${track.album}\0${Math.round(track.durationMs / 1000)}`;
}

function LyricsSkeleton() {
  const widths = ["62%", "84%", "70%", "54%", "78%", "48%"];
  return (
    <div className="relative z-10 flex-1 flex flex-col justify-center gap-3.5 px-6 py-8">
      {widths.map((w, idx) => (
        <div
          key={idx}
          className="h-4 rounded-full bg-[var(--velox-ink)]/10 animate-pulse"
          style={{ width: w, animationDelay: `${idx * 90}ms` }}
        />
      ))}
    </div>
  );
}

function LyricsView({
  sp,
  accent,
  colorMode,
  expanded,
}: {
  sp: SpotifyState;
  accent: string;
  colorMode: "dark" | "light";
  expanded: boolean;
}) {
  const t = useT();
  const problemText = useProblemText();
  const track = sp.track;
  const trackKey = track ? trackLyricsKey(track) : null;

  const [lyrics, setLyrics] = useState<SpotifyLyrics | null>(() =>
    trackKey ? (lyricsCache.get(trackKey) ?? null) : null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const [activeIdx, setActiveIdx] = useState(-1);
  const [manualPaused, setManualPaused] = useState(false);
  const [followNonce, setFollowNonce] = useState(0);
  const [windowVisible, setWindowVisible] = useState(() =>
    typeof document === "undefined" ? true : !document.hidden,
  );
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document === "undefined" ? true : document.hasFocus(),
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pauseTimerRef = useRef<number | undefined>(undefined);
  const hasAutoScrolledRef = useRef(false);
  const activeIdxRef = useRef(activeIdx);
  activeIdxRef.current = activeIdx;
  const spRef = useRef(sp);
  spRef.current = sp;

  // Fetch lyrics whenever the active track changes (cached locally & in Rust).
  useEffect(() => {
    if (!track || !trackKey) {
      setLyrics(null);
      setLoading(false);
      setError(null);
      return;
    }
    const cached = lyricsCache.get(trackKey);
    if (cached) {
      setLyrics(cached);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLyrics(null);
    setLoading(true);
    setError(null);
    spotifyApi
      .lyrics(track.artists, track.name, track.album, track.durationMs)
      .then((res) => {
        if (cancelled) return;
        lyricsCache.set(trackKey, res);
        setLyrics(res);
      })
      .catch((e) => {
        if (!cancelled) setError(errorText(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [trackKey, retryToken]);

  const syncedLines = useMemo(
    () => (lyrics?.syncedLyrics ? parseLrc(lyrics.syncedLyrics) : []),
    [lyrics?.syncedLyrics],
  );
  const plainLines = useMemo(
    () =>
      lyrics?.plainLyrics
        ? lyrics.plainLyrics.replace(/\r\n/g, "\n").split("\n")
        : [],
    [lyrics?.plainLyrics],
  );

  // Track window visibility and focus so we never spin rAF when hidden or unfocused.
  useEffect(() => {
    const onVis = () => setWindowVisible(!document.hidden);
    const onFocus = () => setWindowFocused(true);
    const onBlur = () => setWindowFocused(false);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // Reset scroll position and manual pause when switching tracks.
  useEffect(() => {
    window.clearTimeout(pauseTimerRef.current);
    pauseTimerRef.current = undefined;
    hasAutoScrolledRef.current = false;
    setManualPaused(false);
    lineRefs.current = [];
    scrollRef.current?.scrollTo({ top: 0 });
  }, [trackKey]);

  useEffect(() => {
    hasAutoScrolledRef.current = false;
  }, [syncedLines]);

  useEffect(() => () => window.clearTimeout(pauseTimerRef.current), []);

  // Snap active line immediately on track change, seek, or pause/play updates.
  useEffect(() => {
    if (syncedLines.length === 0) {
      setActiveIdx(-1);
      return;
    }
    const idx = activeLineIndex(syncedLines, spotifyPosition(spRef.current));
    activeIdxRef.current = idx;
    setActiveIdx(idx);
  }, [syncedLines, sp.positionMs, sp.positionAt, sp.playing, trackKey]);

  // Sync loop: runs rAF only while visible, focused, playing, and synced lyrics exist.
  // When visible on another monitor but unfocused, sleeps until the next line timestamp.
  useEffect(() => {
    if (!sp.playing || syncedLines.length === 0 || !windowVisible) return;

    const updateOnce = (): number => {
      const pos = spotifyPosition(spRef.current);
      const next = activeLineIndex(syncedLines, pos);
      if (next !== activeIdxRef.current) {
        activeIdxRef.current = next;
        setActiveIdx(next);
      }
      return pos;
    };

    if (windowFocused) {
      let raf = 0;
      const tick = () => {
        updateOnce();
        raf = window.requestAnimationFrame(tick);
      };
      raf = window.requestAnimationFrame(tick);
      return () => window.cancelAnimationFrame(raf);
    }

    let timer: number | undefined;
    const schedule = () => {
      const pos = updateOnce();
      const nextLine = syncedLines[activeIdxRef.current + 1];
      if (!nextLine) return;
      const wait = Math.max(150, Math.min(2000, nextLine.timeMs - pos + 20));
      timer = window.setTimeout(schedule, wait);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [sp.playing, sp.positionAt, syncedLines, windowVisible, windowFocused]);

  const scrollToLine = useCallback((idx: number, smooth: boolean) => {
    const container = scrollRef.current;
    const row = lineRefs.current[idx];
    if (!container || !row) return;
    const containerRect = container.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const targetTop = computeCenteredScrollTop({
      containerTop: containerRect.top,
      containerHeight: container.clientHeight,
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      rowTop: rowRect.top,
      rowHeight: rowRect.height,
    });
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({
      top: targetTop,
      behavior: smooth && !reduceMotion ? "smooth" : "auto",
    });
  }, []);

  // Auto-center the active line unless the user scrolled manually recently.
  useEffect(() => {
    if (manualPaused || syncedLines.length === 0) return;
    if (activeIdx < 0) {
      if (followNonce > 0) scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const smooth = hasAutoScrolledRef.current;
    hasAutoScrolledRef.current = true;
    scrollToLine(activeIdx, smooth);
  }, [activeIdx, manualPaused, syncedLines.length, followNonce, scrollToLine]);

  const pauseAutoScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight <= el.clientHeight) return;
    setManualPaused(true);
    window.clearTimeout(pauseTimerRef.current);
    pauseTimerRef.current = window.setTimeout(() => {
      setManualPaused(false);
    }, MANUAL_SCROLL_PAUSE_MS);
  }, []);

  const resumeAutoScroll = useCallback(() => {
    window.clearTimeout(pauseTimerRef.current);
    pauseTimerRef.current = undefined;
    const latestIdx =
      syncedLines.length > 0
        ? activeLineIndex(syncedLines, spotifyPosition(spRef.current))
        : -1;
    if (latestIdx !== activeIdxRef.current) {
      activeIdxRef.current = latestIdx;
      setActiveIdx(latestIdx);
    }
    hasAutoScrolledRef.current = true;
    setManualPaused(false);
    setFollowNonce((n) => n + 1);
  }, [syncedLines]);

  const handleSeekLine = useCallback((idx: number, timeMs: number) => {
    window.clearTimeout(pauseTimerRef.current);
    pauseTimerRef.current = undefined;
    hasAutoScrolledRef.current = true;
    setManualPaused(false);
    activeIdxRef.current = idx;
    setActiveIdx(idx);
    spotifySeek(timeMs);
    setFollowNonce((n) => n + 1);
  }, []);

  const handleScrollKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "PageUp" ||
        e.key === "PageDown" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        pauseAutoScroll();
      }
    },
    [pauseAutoScroll],
  );

  const activePillBg = hexToRgba(accent, colorMode === "dark" ? 0.14 : 0.17);
  const activeGlow = hexToRgba(accent, colorMode === "dark" ? 0.28 : 0.2);

  return (
    <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden whitespace-normal">
      {!track ? (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2.5 px-6 text-center text-[12.5px] text-[var(--velox-ink-muted)]">
          <Music2 className="w-6 h-6 opacity-60" />
          <span>{t("spotify.lyrics.noTrack")}</span>
        </div>
      ) : loading ? (
        <LyricsSkeleton />
      ) : error ? (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-[var(--velox-danger-text)]">
          <span>{problemText(error)}</span>
          <button
            type="button"
            onClick={() => setRetryToken((n) => n + 1)}
            className="text-[var(--velox-ink)] underline cursor-pointer"
          >
            {t("spotify.lyrics.retry")}
          </button>
        </div>
      ) : lyrics?.instrumental ? (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2.5 px-6 text-center">
          <div
            className="h-12 w-12 rounded-2xl flex items-center justify-center transition-colors duration-500"
            style={{ backgroundColor: activePillBg, color: accent }}
          >
            <Music2 className={`w-6 h-6 ${sp.playing ? "animate-pulse" : ""}`} />
          </div>
          <div className="text-[14px] font-semibold text-[var(--velox-ink)]">
            {t("spotify.lyrics.instrumental")}
          </div>
          <div className="text-[12px] text-[var(--velox-ink-muted)]">
            {t("spotify.lyrics.instrumentalHint")}
          </div>
        </div>
      ) : syncedLines.length > 0 ? (
        <>
          <div
            ref={scrollRef}
            role="region"
            aria-label={t("spotify.lyrics.aria")}
            onWheel={pauseAutoScroll}
            onTouchMove={pauseAutoScroll}
            onPointerDown={(e) => {
              if (e.target === scrollRef.current) pauseAutoScroll();
            }}
            onKeyDown={handleScrollKeyDown}
            className="relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden whitespace-normal"
            style={{
              maskImage: LYRICS_FADE_MASK,
              WebkitMaskImage: LYRICS_FADE_MASK,
            }}
          >
            <div className={`flex flex-col gap-1 ${expanded ? "px-5 pt-16 pb-44" : "px-4 pt-14 pb-36"}`}>
              {syncedLines.map((line, i) => {
                const isActive = i === activeIdx;
                const isNext = activeIdx >= 0 && i === activeIdx + 1;
                const isPast = activeIdx >= 0 && i < activeIdx;
                const empty = line.text.length === 0;
                const activeSize = expanded ? "text-[19px] leading-[1.32]" : "text-[16.5px] leading-[1.34]";
                const nextSize = expanded ? "text-[15.5px] leading-relaxed" : "text-[14px] leading-relaxed";
                const restSize = expanded ? "text-[14.5px] leading-relaxed" : "text-[13.5px] leading-relaxed";

                return (
                  <button
                    key={`${line.timeMs}-${i}`}
                    ref={(el) => {
                      lineRefs.current[i] = el;
                    }}
                    type="button"
                    onClick={() => handleSeekLine(i, line.timeMs)}
                    title={t("spotify.lyrics.seekTooltip", { time: formatMs(line.timeMs) })}
                    aria-current={isActive ? "true" : undefined}
                    className={`block w-full shrink-0 text-left whitespace-normal break-words px-3 rounded-xl transition-all duration-300 ease-out cursor-pointer border-l-2 ${
                      empty ? "py-1.5" : isActive ? "py-2 my-0.5" : "py-1.5"
                    } ${
                      isActive
                        ? `font-bold tracking-[-0.015em] ${activeSize}`
                        : isNext
                          ? `border-transparent font-medium ${nextSize} text-[var(--velox-ink)]/82 hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]/45`
                          : isPast
                            ? `border-transparent ${restSize} text-[var(--velox-ink-muted)]/48 hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]/45`
                            : `border-transparent ${restSize} text-[var(--velox-ink-secondary)]/62 hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]/45`
                    }`}
                    style={
                      isActive
                        ? {
                            color: accent,
                            borderLeftColor: accent,
                            backgroundColor: activePillBg,
                            boxShadow: `0 8px 24px -12px ${activeGlow}`,
                          }
                        : undefined
                    }
                  >
                    {empty ? (
                      <span
                        className={`inline-flex items-center gap-1.5 py-0.5 ${isActive && sp.playing ? "animate-pulse" : "opacity-55"}`}
                        aria-hidden="true"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-current" />
                        <span className="w-1.5 h-1.5 rounded-full bg-current opacity-75" />
                        <span className="w-1.5 h-1.5 rounded-full bg-current opacity-50" />
                      </span>
                    ) : (
                      line.text
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          {manualPaused && (
            <button
              type="button"
              onClick={resumeAutoScroll}
              className="absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 h-7 px-3.5 rounded-full bg-[var(--velox-elevated)]/90 backdrop-blur-md border shadow-md text-[11.5px] font-medium hover:brightness-110 transition-all cursor-pointer"
              style={{
                color: accent,
                borderColor: hexToRgba(accent, 0.4),
              }}
            >
              {t("spotify.lyrics.syncResume")}
            </button>
          )}
        </>
      ) : plainLines.length > 0 ? (
        <div
          ref={scrollRef}
          role="region"
          aria-label={t("spotify.lyrics.aria")}
          className="relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden whitespace-normal px-5 pt-4 pb-10 space-y-3"
          style={{
            maskImage: "linear-gradient(to bottom, black 0%, black 88%, transparent 100%)",
            WebkitMaskImage: "linear-gradient(to bottom, black 0%, black 88%, transparent 100%)",
          }}
        >
          <div className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[var(--velox-canvas)]/50 border border-[var(--velox-border-subtle)] text-[10.5px] text-[var(--velox-ink-muted)]">
            {t("spotify.lyrics.plainHint")}
          </div>
          <div
            className={`space-y-2 leading-[1.7] text-[var(--velox-ink)]/92 whitespace-pre-wrap break-words select-text ${
              expanded ? "text-[14.5px]" : "text-[13.5px]"
            }`}
          >
            {plainLines.map((line, i) =>
              line.trim() ? <p key={i}>{line}</p> : <div key={i} className="h-2" />,
            )}
          </div>
        </div>
      ) : (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2.5 px-6 text-center text-[12.5px] text-[var(--velox-ink-muted)]">
          <AlignLeft className="w-5 h-5 opacity-60" />
          <span>{t("spotify.lyrics.notFound")}</span>
        </div>
      )}
    </div>
  );
}

type Tab = "lyrics" | "playlists" | "liked";

function LibraryLoginPrompt({ sp }: { sp: SpotifyState }) {
  const t = useT();
  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center text-center px-6 py-6 gap-3.5 whitespace-normal">
      <SpotifyGlyph className="w-9 h-9" />
      <div className="space-y-1 max-w-[270px]">
        <div className="text-[13.5px] font-semibold text-[var(--velox-ink)]">
          {t(sp.reconnect ? "spotify.library.reconnectTitle" : "spotify.library.loginTitle")}
        </div>
        <div className="text-[11.5px] text-[var(--velox-ink-muted)] leading-relaxed">
          {t(sp.reconnect ? "spotify.library.reconnectSubtitle" : "spotify.library.loginSubtitle")}
        </div>
      </div>

      {sp.loggingIn ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-center gap-2 text-[12px] text-[var(--velox-ink-secondary)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: SPOTIFY_GREEN }} />
            <span>{t("spotify.connect.waiting")}</span>
          </div>
          <button
            type="button"
            onClick={spotifyCancelLogin}
            className="text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] underline cursor-pointer"
          >
            {t("spotify.connect.cancel")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void spotifyQuickLogin()}
          className="h-9 px-5 rounded-full text-[12.5px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer"
          style={{ background: SPOTIFY_GREEN }}
        >
          {t(sp.reconnect ? "spotify.library.reconnect" : "spotify.library.loginButton")}
        </button>
      )}

      <div className="w-full max-w-[300px]">
        <CustomAppDisclosure sp={sp} />
      </div>
    </div>
  );
}

function Library({
  sp,
  accent,
  colorMode,
  expanded,
}: {
  sp: SpotifyState;
  accent: string;
  colorMode: "dark" | "light";
  expanded: boolean;
}) {
  const t = useT();
  const [tab, setTab] = useState<Tab>("lyrics");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<SpotifyCollection | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const openCollection = useCallback((c: SpotifyCollection) => {
    setOpen(c);
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const tabBtn = (tId: Tab, label: string, Icon: typeof Heart) => {
    const selected = tab === tId && !open && !query;
    return (
      <button
        type="button"
        onClick={() => {
          setTab(tId);
          setOpen(null);
          setQuery("");
        }}
        className={`h-7 px-3 flex items-center gap-1.5 rounded-full text-[12px] transition-all cursor-pointer ${
          selected
            ? "bg-[var(--velox-ink)] text-[var(--velox-surface)] font-medium shadow-sm"
            : "bg-[var(--velox-canvas)]/40 text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)]/80 hover:text-[var(--velox-ink)]"
        }`}
      >
        <Icon className="w-3.5 h-3.5" />
        {label}
      </button>
    );
  };

  const usable = accountUsable(sp);
  const searching = usable && query.trim().length > 0;
  const showingLyrics = tab === "lyrics" && !open && !searching;

  return (
    <div className="relative z-10 flex-1 min-h-0 flex flex-col">
      <div className="px-3.5 pt-2.5 pb-2 space-y-2 border-b border-[var(--velox-border-subtle)]/50">
        {!usable && desktopStep(sp) !== "missing" && <DesktopFinder />}
        {!showingLyrics && usable && (
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(null);
              }}
              placeholder={t("spotify.search.placeholder")}
              className="w-full h-8 pl-8 pr-7 rounded-full bg-[var(--velox-canvas)]/70 border border-[var(--velox-border)] text-[12.5px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] focus:outline-none focus:border-[var(--velox-border-strong)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("spotify.search.clear")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          {tabBtn("lyrics", t("spotify.lyrics.tab"), AlignLeft)}
          {tabBtn("playlists", t("spotify.tabs.playlists"), ListMusic)}
          {tabBtn("liked", t("spotify.tabs.liked"), Heart)}
        </div>
      </div>

      {showingLyrics ? (
        <LyricsView sp={sp} accent={accent} colorMode={colorMode} expanded={expanded} />
      ) : !usable ? (
        <LibraryLoginPrompt sp={sp} />
      ) : (
        <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-2 pb-2.5 pt-1.5">
          {open ? (
            <>
              <div className="flex items-center gap-2.5 px-2 py-2">
                <button
                  type="button"
                  onClick={() => setOpen(null)}
                  aria-label={t("spotify.list.back")}
                  className="h-7 w-7 shrink-0 flex items-center justify-center rounded-full hover:bg-[var(--velox-hover)] text-[var(--velox-ink-secondary)] cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <Cover src={open.image} size={44} />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold text-[var(--velox-ink)] truncate">{open.name}</div>
                  <div className="text-[11px] text-[var(--velox-ink-muted)] truncate">{open.subtitle}</div>
                </div>
                <PlayAllButtons contextUri={open.uri} />
              </div>
              <TrackList
                listKey={`${open.kind}:${open.id}`}
                kind={open.kind}
                id={open.id}
                contextUri={open.uri}
                fallbackImage={open.image}
                sp={sp}
              />
            </>
          ) : searching ? (
            <SearchView query={query.trim()} sp={sp} onOpen={openCollection} />
          ) : tab === "liked" ? (
            <>
              <div className="flex items-center gap-2.5 px-2 py-2">
                <span
                  className="h-11 w-11 shrink-0 rounded-lg flex items-center justify-center text-white"
                  style={{ background: "linear-gradient(135deg,#4f2bd9,#8fc5c5)" }}
                >
                  <Heart className="w-4 h-4 fill-current" />
                </span>
                <div className="min-w-0 flex-1 text-[13px] font-semibold text-[var(--velox-ink)]">
                  {t("spotify.list.likedTitle")}
                </div>
                <PlayAllButtons contextUri="liked" />
              </div>
              <TrackList listKey="liked" kind="liked" id={null} contextUri="liked" sp={sp} />
            </>
          ) : (
            <PlaylistsView onOpen={openCollection} />
          )}
        </div>
      )}
    </div>
  );
}

/** Spotify tab of the music panel (lazy-loaded: costs nothing until opened). */
export default function SpotifyPanel({ expanded = false }: { expanded?: boolean }) {
  const t = useT();
  const sp = useSpotify();
  const { albumPalette } = useAmbient();
  const colorMode = useColorMode();

  const backdrop = useMemo(
    () => paletteBackdrop(albumPalette, colorMode),
    [albumPalette, colorMode],
  );
  const accent = useMemo(
    () => (albumPalette?.[0] ? readableAccent(albumPalette[0], colorMode) : SPOTIFY_GREEN),
    [albumPalette, colorMode],
  );

  if (!spotifyAvailable) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-center text-[12px] text-[var(--velox-ink-muted)] whitespace-normal">
        {t("spotify.desktopOnly")}
      </div>
    );
  }

  const hasLiveSession = sp.loggedIn || sp.track !== null || sp.desktopDetected;
  if (!hasLiveSession) {
    return <InstantConnectView sp={sp} />;
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden whitespace-normal">
      <PaletteBackdrop background={backdrop} />
      <NowPlaying sp={sp} accent={accent} expanded={expanded} />
      <NoticeLine />
      {sp.error && <ErrorLine text={sp.error} />}
      <Library sp={sp} accent={accent} colorMode={colorMode} expanded={expanded} />
      <div className="relative z-10 px-3.5 py-2 border-t border-[var(--velox-border-subtle)]/65 bg-[var(--velox-elevated)]/55 backdrop-blur-sm flex items-center gap-2 text-[11px] text-[var(--velox-ink-muted)]">
        <SpotifyGlyph className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate flex-1">
          {sp.reconnect
            ? t("spotify.footer.reconnectHint")
            : sp.loggedIn
              ? `${sp.user ? `${sp.user} · ` : ""}${
                  sp.connected
                    ? t("spotify.footer.connected")
                    : sp.source === "smtc" && sp.sourceName
                      ? t("spotify.footer.syncedDesktop", { source: sp.sourceName })
                      : t("spotify.footer.accountReady")
                }`
              : t("spotify.footer.syncedDesktop", { source: sp.sourceName ?? "Spotify Desktop" })}
        </span>
        {accountUsable(sp) ? (
          <button
            type="button"
            onClick={() => {
              pageCache.clear();
              void spotifyLogout();
            }}
            title={t("spotify.footer.logoutTooltip")}
            className="h-6 px-1.5 flex items-center gap-1 rounded hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)] cursor-pointer"
          >
            <LogOut className="w-3 h-3" />
            {t("spotify.footer.logout")}
          </button>
        ) : sp.loggingIn ? (
          <button
            type="button"
            onClick={spotifyCancelLogin}
            className="h-6 px-2 rounded text-[11px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer"
          >
            {t("spotify.connect.cancel")}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void spotifyQuickLogin()}
            className="h-6 px-2.5 rounded-full text-[11px] font-semibold text-black hover:brightness-110 transition-all cursor-pointer"
            style={{ background: SPOTIFY_GREEN }}
          >
            {t(sp.reconnect ? "spotify.library.reconnect" : "spotify.footer.connectAccount")}
          </button>
        )}
      </div>
    </div>
  );
}
