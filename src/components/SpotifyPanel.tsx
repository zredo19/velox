import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Heart,
  ListMusic,
  Loader2,
  LogOut,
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
import {
  errorText,
  formatMs,
  spotifyApi,
  spotifyAvailable,
  type SpotifyCollection,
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
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col px-5 py-5 gap-4">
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
    <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-8 gap-4">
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

/* ---- Now playing ---- */

const Progress = memo(function Progress({ sp }: { sp: SpotifyState }) {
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
          <div className="h-full rounded-full" style={{ width: `${pct}%`, background: SPOTIFY_GREEN }} />
        </div>
      </div>
      <span className="w-8">{formatMs(duration)}</span>
    </div>
  );
});

function NowPlaying({ sp }: { sp: SpotifyState }) {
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
    <div className="px-3.5 pt-3 pb-2.5 border-b border-[var(--velox-border-subtle)] space-y-2">
      <div className="flex items-center gap-3">
        <Cover src={sp.track.image} size={52} />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-[var(--velox-ink)] truncate" title={sp.track.name}>
            {sp.track.name}
          </div>
          <div className="text-[11.5px] text-[var(--velox-ink-muted)] truncate" title={sp.track.artists}>
            {sp.track.artists}
          </div>
        </div>
      </div>
      <Progress sp={sp} />
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => void spotifyControl(sp.shuffle ? "shuffle_off" : "shuffle_on")}
          title={sp.shuffle ? "Aleatorio activado" : "Aleatorio"}
          aria-pressed={sp.shuffle}
          className={iconBtn}
          style={sp.shuffle ? { color: SPOTIFY_GREEN } : undefined}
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
            style={{ accentColor: SPOTIFY_GREEN }}
          />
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

type Tab = "playlists" | "liked";

function Library({ sp }: { sp: SpotifyState }) {
  const [tab, setTab] = useState<Tab>("playlists");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<SpotifyCollection | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const openCollection = useCallback((c: SpotifyCollection) => {
    setOpen(c);
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const tabBtn = (t: Tab, label: string, Icon: typeof Heart) => (
    <button
      type="button"
      onClick={() => {
        setTab(t);
        setOpen(null);
        setQuery("");
      }}
      className={`h-7 px-3 flex items-center gap-1.5 rounded-full text-[12px] transition-colors cursor-pointer ${
        tab === t && !open && !query
          ? "bg-[var(--velox-ink)] text-[var(--velox-surface)] font-medium"
          : "bg-[var(--velox-pill-bg)] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)]"
      }`}
    >
      <Icon className="w-3.5 h-3.5" />
      {label}
    </button>
  );

  const searching = query.trim().length > 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-3 pt-2.5 pb-2 space-y-2">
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
        <div className="flex items-center gap-1.5">
          {tabBtn("playlists", "Playlists", ListMusic)}
          {tabBtn("liked", "Me gusta", Heart)}
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-2">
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
    </div>
  );
}

/** Spotify tab of the music panel (lazy-loaded: costs nothing until opened). */
export default function SpotifyPanel() {
  const sp = useSpotify();
  const [legacy, setLegacy] = useState(readLegacy);
  const chooseLegacy = (on: boolean) => {
    writeLegacy(on);
    setLegacy(on);
  };

  // Opening the tab connects with the saved login (the session closes itself when idle).
  useEffect(() => {
    if (sp.loggedIn && !sp.connected && !sp.connecting) void spotifyConnect();
  }, [sp.loggedIn, sp.connected, sp.connecting]);

  if (!spotifyAvailable) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-[12px] text-[var(--velox-ink-muted)]">
        Spotify solo funciona dentro de la app de Velox.
      </div>
    );
  }
  // App mode is the default way in; the librespot device stays available as "modo antiguo".
  if (!sp.webMode && !legacy) return <AppSetupView sp={sp} onLegacy={() => chooseLegacy(true)} />;
  if (!sp.loggedIn) return <LoginView sp={sp} />;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <NowPlaying sp={sp} />
      {sp.error && <ErrorLine text={sp.error} />}
      {sp.connected ? (
        <Library sp={sp} />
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
