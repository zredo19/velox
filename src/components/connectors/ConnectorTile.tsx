import { FolderTree, Globe, MousePointerClick, type LucideIcon } from "lucide-react";
import type { ConnectorInfo } from "../../lib/connectorsTypes";
import { isDarkColor } from "../../lib/connectors";
import { BRAND_ICONS } from "./brandIcons";

/** Built-ins without a Simple Icons logo get a neutral glyph. */
const GLYPHS: Record<string, LucideIcon> = {
  playwright: MousePointerClick,
  fetch: Globe,
  filesystem: FolderTree,
};

/**
 * Logo tile: the brand logo (monochrome, brand color) on a soft tint of that color. Very dark
 * brand colors (GitHub, Notion) draw in the theme's ink so they stay visible on dark themes.
 * Custom connectors show their initials.
 */
export function ConnectorTile({
  connector,
  size = 36,
}: {
  connector: Pick<ConnectorInfo, "id" | "icon" | "custom">;
  size?: number;
}) {
  const brand = connector.custom ? undefined : BRAND_ICONS[connector.id];
  const Glyph = connector.custom ? undefined : GLYPHS[connector.id];
  const color = brand?.hex ?? connector.icon.color;
  const ink = isDarkColor(color) ? "var(--velox-ink)" : color;
  const glyphSize = Math.round(size * 0.55);
  return (
    <div
      aria-hidden="true"
      className="shrink-0 rounded-lg flex items-center justify-center border select-none"
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, ${isDarkColor(color) ? "var(--velox-ink)" : color} 13%, transparent)`,
        borderColor: `color-mix(in srgb, ${isDarkColor(color) ? "var(--velox-ink)" : color} 22%, transparent)`,
      }}
    >
      {brand ? (
        <svg viewBox="0 0 24 24" width={glyphSize} height={glyphSize} fill={ink} role="img">
          <title>{brand.title}</title>
          <path d={brand.path} />
        </svg>
      ) : Glyph ? (
        <Glyph style={{ width: glyphSize, height: glyphSize, color: ink }} strokeWidth={1.8} />
      ) : (
        <span
          className="font-semibold"
          style={{ color: ink, fontSize: Math.round(size * 0.36), letterSpacing: "-0.02em" }}
        >
          {connector.icon.letter}
        </span>
      )}
    </div>
  );
}
