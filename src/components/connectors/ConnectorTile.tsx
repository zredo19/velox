import type { ConnectorInfo } from "../../lib/connectorsTypes";

/** Colored tile with the connector's initials. */
export function ConnectorTile({
  icon,
  size = 36,
}: {
  icon: ConnectorInfo["icon"];
  size?: number;
}) {
  return (
    <div
      aria-hidden="true"
      className="shrink-0 rounded-lg flex items-center justify-center font-semibold text-white shadow-sm select-none"
      style={{
        width: size,
        height: size,
        background: icon.color,
        fontSize: Math.round(size * 0.36),
        letterSpacing: "-0.02em",
      }}
    >
      {icon.letter}
    </div>
  );
}
