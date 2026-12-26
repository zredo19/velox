/**
 * Player inside Velox: Spotify's official Web Playback SDK in the WebView (Widevine). It
 * registers the Connect device "Velox"; the backend points Web API playback at its device id.
 *
 * Nothing loads until the user plays something in Velox. Lifecycle: see spotifyPlayer.ts.
 */
import { spotifyApi } from "./spotify";
import {
  createPlayerManager,
  type PlayerManager,
  type SdkNamespace,
  type WebPlayerState,
} from "./spotifyPlayer";

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";

declare global {
  interface Window {
    Spotify?: SdkNamespace;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

let sdkPromise: Promise<SdkNamespace> | null = null;
let manager: PlayerManager | null = null;

function loadSdk(): Promise<SdkNamespace> {
  if (window.Spotify) return Promise.resolve(window.Spotify);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<SdkNamespace>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      window.clearTimeout(timer);
      sdkPromise = null;
      script.remove();
      reject("spotify:offline");
    };
    const timer = window.setTimeout(fail, 15000);
    window.onSpotifyWebPlaybackSDKReady = () => {
      window.clearTimeout(timer);
      if (window.Spotify) resolve(window.Spotify);
      else fail();
    };
    script.src = SDK_URL;
    script.async = true;
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return sdkPromise;
}

/** Load the SDK if needed and wait for a ready player; rejects with `spotify:<code>`. */
export async function ensureWebPlayer(
  volume: number,
  onState: (s: WebPlayerState | null) => void,
  onProblem: (error: string) => void,
): Promise<void> {
  manager ??= createPlayerManager({
    loadSdk,
    getToken: () => spotifyApi.webToken(),
    setDevice: (id) => spotifyApi.webDevice(id),
    onState,
    onProblem,
  });
  await manager.ensure(volume);
}

export function webPlayerReady(): boolean {
  return manager?.ready() ?? false;
}

/**
 * Unlocks audio in the WebView; best inside a click/keypress (autoplay policy).
 * Safe to call any time.
 */
export function unlockWebAudio(): void {
  void manager?.player()?.activateElement().catch(() => {});
}

const player = () => manager?.player();

export async function webToggle(): Promise<void> {
  await player()?.togglePlay();
}
export async function webPlay(): Promise<void> {
  await player()?.resume();
}
export async function webPause(): Promise<void> {
  await player()?.pause();
}
export async function webNext(): Promise<void> {
  await player()?.nextTrack();
}
export async function webPrev(): Promise<void> {
  await player()?.previousTrack();
}
export async function webSeek(ms: number): Promise<void> {
  await player()?.seek(Math.max(0, Math.round(ms)));
}
export async function webSetVolume(v: number): Promise<void> {
  await player()?.setVolume(Math.max(0, Math.min(1, v)));
}

/** Drop the player so the "Velox" device disappears (logout, or before starting over). */
export function stopWebPlayer(): void {
  manager?.stop();
}
