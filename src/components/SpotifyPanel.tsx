import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignLeft,
  ArrowLeft,
  Check,
  Copy,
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
import {
  clearSpotifyError,
  spotifyAppLogin,
  spotifyCancelLogin,
  spotifyConnect,
  spotifyControl,
  spotifyLogin,
  spotifyLogout,
  spotifyPlay,
  spotifyPosition,
  spotifySeek,
  spotifySetVolume,
  useSpotify,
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

function Cover({ src, size, round = false }: { src: string | null; size: number; round?: boolean }) {
  return src ? (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      draggable={false}
      className={`shrink-0 object-cover bg-[var(--velox-tint)] ${round ? "rounded-full" : "rounded-md"}`}
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      className="shrink-0 rounded-md bg-[var(--velox-tint)] flex items-center justify-center text-[var(--velox-ink-faint)]"
      style={{ width: size, height: size }}
    >
      <ListMusic className="w-3.5 h-3.5" />
    </span>
  );
}

function Bars() {
  return (
    <span className="flex items-end gap-[2px] h-3 w-3 shrink-0" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-[3px] rounded-sm"
          style={{
            height: "100%",
            background: SPOTIFY_GREEN,
            animation: `velox-eq 0.9s ${i * 0.18}s ease-in-out infinite alternate`,
          }}
        />
      ))}
    </span>
  );
}

/* ---- App mode setup (the user's own Spotify app) ---- */

const REDIRECT_URI = "http://127.0.0.1:8898/login";
const LEGACY_KEY = "velox.spotify.legacy";

function readLegacy(): boolean {
  try {
    return localStorage.getItem(LEGACY_KEY) === "1";
  } catch {
    return false;
  }
}

function writeLegacy(on: boolean) {
  try {
    if (on) localStorage.setItem(LEGACY_KEY, "1");
    else localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* private mode: the choice lasts this session */
  }
}

function AppSetupView({ sp, onLegacy }: { sp: SpotifyState; onLegacy: () => void }) {
  const [clientId, setClientId] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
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
  }, []);

  const valid = /^[0-9a-fA-F]{32}$/.test(clientId.trim());
  const copy = () => {
    void navigator.clipboard.writeText(REDIRECT_URI).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  const step = "flex gap-2 text-[11.5px] leading-relaxed text-[var(--velox-ink-secondary)]";
  const num =
    "shrink-0 w-4 h-4 mt-[2px] rounded-full bg-[var(--velox-hover)] text-[10px] font-bold flex items-center justify-center text-[var(--velox-ink)]";

  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col px-5 py-5 gap-4 whitespace-normal">
      <div className="flex items-center gap-3">
        <SpotifyGlyph className="w-9 h-9 shrink-0" />
        <div>
          <div className="text-[14px] font-semibold text-[var(--velox-ink)]">Escucha Spotify en Velox</div>
          <div className="text-[11.5px] text-[var(--velox-ink-muted)] leading-snug">
            Conecta tu propia app de Spotify (gratis, se hace una vez).
          </div>
        </div>
      </div>

      <ol className="space-y-2">
        <li className={step}>
          <span className={num}>1</span>
          <span>
            Abre el{" "}
            <button
              type="button"
              onClick={() => void spotifyApi.openDashboard().catch(() => {})}
              className="inline-flex items-center gap-0.5 font-semibold text-[var(--velox-ink)] underline cursor-pointer"
            >
              panel de Spotify Developer <ExternalLink className="w-3 h-3" />
            </button>{" "}
            y toca «Create app» (nombre y descripción, lo que quieras).
          </span>
        </li>
        <li className={step}>
          <span className={num}>2</span>
          <span className="min-w-0">
            En «Redirect URIs» agrega esta dirección:
            <button
              type="button"
              onClick={copy}
              title="Copiar"
              className="mt-1 w-full flex items-center gap-2 px-2 py-1 rounded-md bg-[var(--velox-hover)] font-mono text-[11px] text-[var(--velox-ink)] cursor-pointer"
            >
              <span className="truncate flex-1 text-left">{REDIRECT_URI}</span>
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </span>
        </li>
        <li className={step}>
          <span className={num}>3</span>
          <span>Marca «Web API» y «Web Playback SDK», acepta los términos y guarda.</span>
        </li>
        <li className={step}>
          <span className={num}>4</span>
          <span>Copia el «Client ID» de la app y pégalo aquí:</span>
        </li>
      </ol>

      <input
        value={clientId}
        onChange={(e) => setClientId(e.target.value)}
        placeholder="Client ID (32 caracteres)"
        spellCheck={false}
        className="h-9 px-3 rounded-lg bg-[var(--velox-hover)] text-[12.5px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none"
      />

      {sp.loggingIn ? (
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2 text-[12.5px] text-[var(--velox-ink-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            Acepta el permiso en el navegador…
          </div>
          <button
            type="button"
            onClick={spotifyCancelLogin}
            className="text-[12px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] underline cursor-pointer"
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={!valid}
          onClick={() => void spotifyAppLogin(clientId.trim())}
          className="h-10 rounded-full text-[13px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          style={{ background: SPOTIFY_GREEN }}
        >
          Conectar mi app
        </button>
      )}
      {sp.error && <ErrorLine text={sp.error} />}

      <div className="mt-auto text-center text-[11px] text-[var(--velox-ink-faint)]">
        Requiere Spotify Premium.{" "}
        <button type="button" onClick={onLegacy} className="underline cursor-pointer hover:text-[var(--velox-ink-muted)]">
          Usar el modo antiguo
        </button>
      </div>
    </div>
  );
}

/* ---- Login ---- */

function LoginView({ sp }: { sp: SpotifyState }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-8 gap-4 whitespace-normal">
      <SpotifyGlyph className="w-12 h-12" />
      <div>
        <div className="text-[15px] font-semibold text-[var(--velox-ink)]">Tu Spotify dentro de Velox</div>
        <div className="mt-1 text-[12px] text-[var(--velox-ink-muted)] leading-relaxed">
          Tus playlists, tus Me gusta y el buscador. El audio sale de Velox, que aparece como el
          dispositivo «Velox» en tu Spotify.
        </div>
      </div>
      {sp.loggingIn ? (
        <div className="w-full space-y-2">
          <div className="flex items-center justify-center gap-2 text-[12.5px] text-[var(--velox-ink-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            Termina de iniciar sesión en el navegador…
          </div>
          <button
            type="button"
            onClick={spotifyCancelLogin}
            className="text-[12px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] underline cursor-pointer"
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void spotifyLogin()}
          className="h-10 px-6 rounded-full text-[13px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer"
          style={{ background: SPOTIFY_GREEN }}
        >
          Conectar con Spotify
        </button>
      )}
      <div className="text-[11px] text-[var(--velox-ink-faint)]">Requiere Spotify Premium.</div>
      {sp.error && <ErrorLine text={sp.error} />}
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <button
      type="button"
      onClick={clearSpotifyError}
      title="Ocultar"
      className="w-full text-left text-[11.5px] text-[var(--velox-danger-text)] px-3 py-1.5 cursor-pointer"
    >
      {text}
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

/* ---- Now playing ---- */

const Progress = memo(function Progress({ sp, accent }: { sp: SpotifyState; accent: string }) {
  const [, tick] = useState(0);
  const barRef = useRef<HTMLDivElement | null>(null);
  // Re-render once a second only while something plays and the panel is open.
  useEffect(() => {
    if (!sp.playing) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [sp.playing]);

  const duration = sp.track?.durationMs ?? 0;
  const pos = spotifyPosition(sp);
  const pct = duration > 0 ? (pos / duration) * 100 : 0;

  const seek = (e: React.MouseEvent) => {
    const el = barRef.current;
    if (!el || duration <= 0) return;
    const r = el.getBoundingClientRect();
    spotifySeek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration);
  };

  return (
    <div className="flex items-center gap-2 text-[10.5px] font-mono tabular-nums text-[var(--velox-ink-muted)]">
      <span className="w-8 text-right">{formatMs(pos)}</span>
      <div
        ref={barRef}
        onClick={seek}
        className="group relative flex-1 h-3 flex items-center cursor-pointer"
        role="slider"
        aria-label="Posición"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={pos}
      >
        <div className="w-full h-[3px] rounded-full bg-[var(--velox-border-strong)] overflow-hidden">
          <div
            className="h-full rounded-full transition-[background-color] duration-500 ease-out"
            style={{ width: `${pct}%`, backgroundColor: accent }}
          />
        </div>
      </div>
      <span className="w-8">{formatMs(duration)}</span>
    </div>
  );
});

function NowPlaying({
  sp,
  backdrop,
  accent,
}: {
  sp: SpotifyState;
  backdrop: string | null;
  accent: string;
}) {
  const VolumeIcon = sp.volume === 0 ? VolumeX : sp.volume < 0.5 ? Volume1 : Volume2;
  const iconBtn =
    "h-8 w-8 flex items-center justify-center rounded-full text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default";

  if (!sp.track) {
    return (
      <div className="px-3.5 py-3 border-b border-[var(--velox-border-subtle)] flex items-center gap-3">
        <span className="h-12 w-12 shrink-0 rounded-lg bg-[var(--velox-tint)] flex items-center justify-center">
          <SpotifyGlyph className="w-6 h-6" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] text-[var(--velox-ink)]">
            {sp.connecting ? "Conectando…" : "Nada sonando en Velox"}
          </div>
          <button
            type="button"
            onClick={() => void spotifyControl("here")}
            disabled={!sp.connected}
            className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] cursor-pointer disabled:opacity-50 disabled:cursor-default"
          >
            <Smartphone className="w-3 h-3" />
            Traer lo que suena en tu cuenta
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden px-3.5 pt-3 pb-2.5 border-b border-[var(--velox-border-subtle)] space-y-2">
      <PaletteBackdrop background={backdrop} />
      <div className="relative z-10 space-y-2">
        <div className="flex items-center gap-3">
          <div className="shrink-0 rounded-md ring-1 ring-black/10 dark:ring-white/10 shadow-sm overflow-hidden">
            <Cover src={sp.track.image} size={52} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-[var(--velox-ink)] truncate" title={sp.track.name}>
              {sp.track.name}
            </div>
            <div className="text-[11.5px] text-[var(--velox-ink-muted)] truncate" title={sp.track.artists}>
              {sp.track.artists}
            </div>
          </div>
        </div>
        <Progress sp={sp} accent={accent} />
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void spotifyControl(sp.shuffle ? "shuffle_off" : "shuffle_on")}
            title={sp.shuffle ? "Aleatorio activado" : "Aleatorio"}
            aria-pressed={sp.shuffle}
            className={iconBtn}
            style={sp.shuffle ? { color: accent } : undefined}
          >
            <Shuffle className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={() => void spotifyControl("prev")} title="Anterior" className={iconBtn}>
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void spotifyControl("toggle")}
            title={sp.playing ? "Pausar" : "Reproducir"}
            className="h-9 w-9 flex items-center justify-center rounded-full bg-[var(--velox-ink)] text-[var(--velox-surface)] hover:scale-105 active:scale-95 transition-transform cursor-pointer"
          >
            {sp.playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          <button type="button" onClick={() => void spotifyControl("next")} title="Siguiente" className={iconBtn}>
            <SkipForward className="w-4 h-4" />
          </button>
          <div className="flex-1 flex items-center gap-1.5 pl-2">
            <VolumeIcon className="w-3.5 h-3.5 shrink-0 text-[var(--velox-ink-muted)]" />
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={sp.volume}
              onChange={(e) => spotifySetVolume(Number(e.target.value))}
              aria-label="Volumen de Spotify"
              className="flex-1 min-w-0 cursor-pointer"
              style={{ accentColor: accent }}
            />
          </div>
        </div>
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
        current ? "bg-[var(--velox-active)]" : "hover:bg-[var(--velox-hover)]"
      }`}
    >
      <Cover src={track.image} size={34} />
      <span className="min-w-0 flex-1">
        <span
          className="block text-[12.5px] truncate"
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
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={() => onOpen(c)}
        className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
      >
        <Cover src={c.image} size={40} />
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] text-[var(--velox-ink)] truncate">{c.name}</span>
          <span className="block text-[11px] text-[var(--velox-ink-muted)] truncate">
            {c.kind === "album" ? "Álbum" : "Playlist"}
            {c.subtitle ? ` · ${c.subtitle}` : ""}
            {c.total ? ` · ${c.total} canciones` : ""}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => void spotifyPlay(c.uri, null)}
        title="Reproducir"
        className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 hidden group-hover:flex items-center justify-center rounded-full text-black shadow-md cursor-pointer hover:scale-105 transition-transform"
        style={{ background: SPOTIFY_GREEN }}
      >
        <Play className="w-3.5 h-3.5 ml-0.5" />
      </button>
    </div>
  );
}

function ListStatus({ loading, error, empty, onRetry }: { loading: boolean; error: string | null; empty: boolean; onRetry: () => void }) {
  if (error)
    return (
      <div className="px-3 py-4 text-center text-[11.5px] text-[var(--velox-danger-text)] space-y-1.5">
        <div>{error}</div>
        <button type="button" onClick={onRetry} className="underline cursor-pointer">
          Reintentar
        </button>
      </div>
    );
  if (loading)
    return (
      <div className="py-4 flex justify-center text-[var(--velox-ink-muted)]">
        <Loader2 className="w-4 h-4 animate-spin" />
      </div>
    );
  if (empty) return <div className="px-3 py-6 text-center text-[12px] text-[var(--velox-ink-muted)]">Nada por aquí.</div>;
  return null;
}

function PlayAllButtons({ contextUri }: { contextUri: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => void spotifyPlay(contextUri, null)}
        title="Reproducir"
        className="h-8 w-8 flex items-center justify-center rounded-full text-black hover:scale-105 active:scale-95 transition-transform cursor-pointer"
        style={{ background: SPOTIFY_GREEN }}
      >
        <Play className="w-3.5 h-3.5 ml-0.5" />
      </button>
      <button
        type="button"
        onClick={() => void spotifyPlay(contextUri, null, true)}
        title="Reproducir en aleatorio"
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
    (t: SpotifyTrack) => void spotifyPlay(contextUri, t.uri),
    [contextUri],
  );
  const currentUri = sp.track?.uri;
  return (
    <>
      {list?.items.map((t) => (
        <TrackRow
          key={t.uri}
          track={fallbackImage && !t.image ? { ...t, image: fallbackImage } : t}
          current={t.uri === currentUri}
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

function SearchView({ query, sp, onOpen }: { query: string; sp: SpotifyState; onOpen: (c: SpotifyCollection) => void }) {
  const [results, setResults] = useState<SpotifySearchResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const t = window.setTimeout(() => {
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
      window.clearTimeout(t);
    };
  }, [query]);

  const onPlayTrack = useCallback((t: SpotifyTrack) => void spotifyPlay(null, t.uri), []);
  const heading = "px-2 pt-2 pb-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]";

  if (error) return <ListStatus loading={false} error={error} empty={false} onRetry={() => setResults(null)} />;
  if (!results) return <ListStatus loading empty={false} error={null} onRetry={() => {}} />;
  const empty = !results.tracks.length && !results.playlists.length && !results.albums.length;
  return (
    <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
      {empty && <ListStatus loading={false} error={null} empty onRetry={() => {}} />}
      {results.tracks.length > 0 && <div className={heading}>Canciones</div>}
      {results.tracks.map((t) => (
        <TrackRow
          key={t.uri}
          track={t}
          current={t.uri === sp.track?.uri}
          playing={sp.playing}
          onPlay={onPlayTrack}
        />
      ))}
      {results.playlists.length > 0 && <div className={heading}>Playlists</div>}
      {results.playlists.map((c) => <CollectionRow key={c.id} c={c} onOpen={onOpen} />)}
      {results.albums.length > 0 && <div className={heading}>Álbumes</div>}
      {results.albums.map((c) => <CollectionRow key={c.id} c={c} onOpen={onOpen} />)}
    </div>
  );
}

/* ---- Synchronized lyrics (LRCLIB) ---- */

const lyricsCache = new Map<string, SpotifyLyrics>();
const MANUAL_SCROLL_PAUSE_MS = 5000;

function trackLyricsKey(track: NonNullable<SpotifyState["track"]>): string {
  return `${track.uri}\0${track.artists}\0${track.name}\0${track.album}\0${Math.round(track.durationMs / 1000)}`;
}

function LyricsView({
  sp,
  backdrop,
  accent,
  colorMode,
}: {
  sp: SpotifyState;
  backdrop: string | null;
  accent: string;
  colorMode: "dark" | "light";
}) {
  const t = useT();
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

  const activePillBg = hexToRgba(accent, colorMode === "dark" ? 0.13 : 0.16);

  return (
    <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden whitespace-normal">
      <PaletteBackdrop background={backdrop} />
      {!track ? (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-[var(--velox-ink-muted)]">
          <Music2 className="w-5 h-5 opacity-70" />
          <span>{t("spotify.lyrics.noTrack")}</span>
        </div>
      ) : loading ? (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-[var(--velox-ink-muted)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>{t("spotify.lyrics.loading")}</span>
        </div>
      ) : error ? (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-[var(--velox-danger-text)]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setRetryToken((n) => n + 1)}
            className="text-[var(--velox-ink)] underline cursor-pointer"
          >
            {t("spotify.lyrics.retry")}
          </button>
        </div>
      ) : lyrics?.instrumental ? (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-1.5 px-6 text-center">
          <Music2 className="w-6 h-6 transition-colors duration-500" style={{ color: accent }} />
          <div className="text-[13px] font-medium text-[var(--velox-ink)]">
            {t("spotify.lyrics.instrumental")}
          </div>
          <div className="text-[11.5px] text-[var(--velox-ink-muted)]">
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
          >
            <div className="flex flex-col gap-1 px-3.5 pt-12 pb-36">
              {syncedLines.map((line, i) => {
                const isActive = i === activeIdx;
                const isPast = activeIdx >= 0 && i < activeIdx;
                const empty = line.text.length === 0;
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
                    className={`block w-full shrink-0 text-left whitespace-normal break-words px-2.5 rounded-lg transition-all duration-300 cursor-pointer border-l-2 ${
                      empty ? "py-1" : "py-1.5"
                    } ${
                      isActive
                        ? "font-semibold text-[14px] leading-snug"
                        : isPast
                          ? "border-transparent text-[12.5px] leading-relaxed text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]/60"
                          : "border-transparent text-[12.5px] leading-relaxed text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]/60"
                    }`}
                    style={
                      isActive
                        ? {
                            color: accent,
                            borderLeftColor: accent,
                            backgroundColor: activePillBg,
                          }
                        : undefined
                    }
                  >
                    {empty ? (
                      <span className="inline-block tracking-[0.25em] text-[11px] opacity-65" aria-hidden="true">
                        •••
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
              className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 h-7 px-3 rounded-full bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] shadow-md text-[11.5px] font-medium hover:brightness-110 transition-all cursor-pointer"
              style={{ color: accent }}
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
          className="relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden whitespace-normal px-4 pt-3 pb-6 space-y-2"
        >
          <div className="inline-flex items-center px-2 py-0.5 rounded-full bg-[var(--velox-pill-bg)] border border-[var(--velox-pill-border)] text-[10.5px] text-[var(--velox-ink-muted)]">
            {t("spotify.lyrics.plainHint")}
          </div>
          <div className="space-y-1.5 text-[12.5px] leading-relaxed text-[var(--velox-ink)] whitespace-pre-wrap break-words select-text">
            {plainLines.map((line, i) =>
              line.trim() ? <p key={i}>{line}</p> : <div key={i} className="h-2" />,
            )}
          </div>
        </div>
      ) : (
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-[var(--velox-ink-muted)]">
          <AlignLeft className="w-5 h-5 opacity-70" />
          <span>{t("spotify.lyrics.notFound")}</span>
        </div>
      )}
    </div>
  );
}

type Tab = "playlists" | "liked" | "lyrics";

function Library({
  sp,
  backdrop,
  accent,
  colorMode,
}: {
  sp: SpotifyState;
  backdrop: string | null;
  accent: string;
  colorMode: "dark" | "light";
}) {
  const t = useT();
  const [tab, setTab] = useState<Tab>("playlists");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<SpotifyCollection | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const openCollection = useCallback((c: SpotifyCollection) => {
    setOpen(c);
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const tabBtn = (tId: Tab, label: string, Icon: typeof Heart) => (
    <button
      type="button"
      onClick={() => {
        setTab(tId);
        setOpen(null);
        setQuery("");
      }}
      className={`h-7 px-3 flex items-center gap-1.5 rounded-full text-[12px] transition-colors cursor-pointer ${
        tab === tId && !open && !query
          ? "bg-[var(--velox-ink)] text-[var(--velox-surface)] font-medium"
          : "bg-[var(--velox-pill-bg)] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)]"
      }`}
    >
      <Icon className="w-3.5 h-3.5" />
      {label}
    </button>
  );

  const searching = query.trim().length > 0;
  const showingLyrics = tab === "lyrics" && !open && !searching;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-3 pt-2.5 pb-2 space-y-2 border-b border-[var(--velox-border-subtle)]/60">
        {!showingLyrics && (
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(null);
              }}
              placeholder="¿Qué quieres escuchar?"
              className="w-full h-8 pl-8 pr-7 rounded-full bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12.5px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] focus:outline-none focus:border-[var(--velox-border-strong)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Borrar búsqueda"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          {tabBtn("playlists", "Playlists", ListMusic)}
          {tabBtn("liked", "Me gusta", Heart)}
          {tabBtn("lyrics", t("spotify.lyrics.tab"), AlignLeft)}
        </div>
      </div>

      {showingLyrics ? (
        <LyricsView sp={sp} backdrop={backdrop} accent={accent} colorMode={colorMode} />
      ) : (
        <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-2 pt-1">
          {open ? (
            <>
              <div className="flex items-center gap-2.5 px-2 py-2">
                <button
                  type="button"
                  onClick={() => setOpen(null)}
                  aria-label="Volver"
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
                  className="h-11 w-11 shrink-0 rounded-md flex items-center justify-center text-white"
                  style={{ background: "linear-gradient(135deg,#4f2bd9,#8fc5c5)" }}
                >
                  <Heart className="w-4 h-4 fill-current" />
                </span>
                <div className="min-w-0 flex-1 text-[13px] font-semibold text-[var(--velox-ink)]">Tus Me gusta</div>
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
export default function SpotifyPanel() {
  const sp = useSpotify();
  const { albumPalette } = useAmbient();
  const colorMode = useColorMode();
  const [legacy, setLegacy] = useState(readLegacy);
  const chooseLegacy = (on: boolean) => {
    writeLegacy(on);
    setLegacy(on);
  };

  const backdrop = useMemo(
    () => paletteBackdrop(albumPalette, colorMode),
    [albumPalette, colorMode],
  );
  const accent = useMemo(
    () => (albumPalette?.[0] ? readableAccent(albumPalette[0], colorMode) : SPOTIFY_GREEN),
    [albumPalette, colorMode],
  );

  // Opening the tab connects with the saved login (the session closes itself when idle).
  useEffect(() => {
    if (sp.loggedIn && !sp.connected && !sp.connecting) void spotifyConnect();
  }, [sp.loggedIn, sp.connected, sp.connecting]);

  if (!spotifyAvailable) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-[12px] text-[var(--velox-ink-muted)] whitespace-normal">
        Spotify solo funciona dentro de la app de Velox.
      </div>
    );
  }
  // App mode is the default way in; the librespot device stays available as "modo antiguo".
  if (!sp.webMode && !legacy) return <AppSetupView sp={sp} onLegacy={() => chooseLegacy(true)} />;
  if (!sp.loggedIn) return <LoginView sp={sp} />;

  return (
    <div className="flex-1 min-h-0 flex flex-col whitespace-normal">
      <NowPlaying sp={sp} backdrop={backdrop} accent={accent} />
      {sp.error && <ErrorLine text={sp.error} />}
      {sp.connected ? (
        <Library sp={sp} backdrop={backdrop} accent={accent} colorMode={colorMode} />
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-[12px] text-[var(--velox-ink-muted)]">
          {sp.connecting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Conectando con Spotify…
            </>
          ) : (
            <button
              type="button"
              onClick={() => void spotifyConnect(true)}
              className="h-8 px-4 rounded-full text-[12px] font-semibold text-black cursor-pointer"
              style={{ background: SPOTIFY_GREEN }}
            >
              Conectar
            </button>
          )}
        </div>
      )}
      <div className="px-3.5 py-2 border-t border-[var(--velox-border-subtle)] flex items-center gap-2 text-[11px] text-[var(--velox-ink-muted)]">
        <SpotifyGlyph className="w-3.5 h-3.5" />
        <span className="truncate flex-1">
          {sp.user ? `${sp.user} · ` : ""}
          {sp.connected ? "Velox está en tus dispositivos" : "Desconectado"}
        </span>
        {!sp.webMode && (
          <button
            type="button"
            onClick={() => chooseLegacy(false)}
            title="Conectar tu propia app de Spotify para escuchar en Velox"
            className="h-6 px-1.5 rounded hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)] cursor-pointer"
          >
            Usar mi app
          </button>
        )}
        <button
          type="button"
          onClick={() => void spotifyLogout()}
          title="Desconectar cuenta de Spotify"
          className="h-6 px-1.5 flex items-center gap-1 rounded hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)] cursor-pointer"
        >
          <LogOut className="w-3 h-3" />
          Salir
        </button>
      </div>
    </div>
  );
}
