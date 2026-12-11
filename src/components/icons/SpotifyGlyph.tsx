/** Spotify green, used for Spotify controls only. */
export const SPOTIFY_GREEN = "#1DB954";

export function SpotifyGlyph({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="12" fill={SPOTIFY_GREEN} />
      <path
        d="M6.2 9.3c3.9-1.1 8.2-.8 11.6 1.1M6.9 12.5c3.2-.9 6.7-.6 9.5 1M7.6 15.5c2.5-.7 5.1-.5 7.3.8"
        fill="none"
        stroke="#000"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
