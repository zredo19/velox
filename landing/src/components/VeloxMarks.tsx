import { memo, useId } from "react";
import type { AgentBrandId } from "../data/veloxContent";

// Authentic SVG paths sourced directly from src/components/icons/AgentIcons.tsx and src/themes/<agent>/logo.ts
const CLAUDE_PATH =
  "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";

const ANTIGRAVITY_PATH =
  "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z";

const ANTIGRAVITY_RAMPS = {
  left: ["#F6912E", "#DBB131", "#7CC251", "#43AEAB", "#64B6F6"],
  right: ["#EF5442", "#E14F59", "#8F64B4", "#4A81F0", "#3886FB"],
} as const;

const OPENAI_BLOSSOM_PATH =
  "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";

const OPENCODE_OUTER_PATH = "M16 6H8v12h8V6zm4 16H4V2h16v20z";
const OPENCODE_INNER_BLOCK_PATH = "M8 12h8v6H8z";

export interface MarkProps {
  className?: string;
}

export const VeloxLogo = memo(function VeloxLogo({
  className,
  monochrome = false,
}: MarkProps & { monochrome?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");

  if (monochrome) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <rect
          x="1.25"
          y="1.25"
          width="21.5"
          height="21.5"
          rx="5.5"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="M5.6 8.2L8.9 12L5.6 15.8"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M11.6 8.2H18.4" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
        <path d="M11.6 12H16.6" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
        <path d="M11.6 15.8H13.6" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
        <rect x="15.2" y="14.6" width="2.3" height="2.4" rx="0.5" fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}bg`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1B2233" />
          <stop offset="1" stopColor="#0C1019" />
        </linearGradient>
        <linearGradient id={`${id}rim`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F08F69" />
          <stop offset="0.5" stopColor="#7AA8FF" />
          <stop offset="1" stopColor="#19C37D" />
        </linearGradient>
      </defs>
      <rect x="1.25" y="1.25" width="21.5" height="21.5" rx="5.5" fill={`url(#${id}bg)`} />
      <rect
        x="1.25"
        y="1.25"
        width="21.5"
        height="21.5"
        rx="5.5"
        stroke={`url(#${id}rim)`}
        strokeOpacity="0.8"
        strokeWidth="1.1"
      />
      <path
        d="M5.6 8.2L8.9 12L5.6 15.8"
        stroke="#F2F5FB"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M11.6 8.2H18.4" stroke="#F08F69" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M11.6 12H16.6" stroke="#7AA8FF" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M11.6 15.8H13.6" stroke="#19C37D" strokeWidth="2.1" strokeLinecap="round" />
      <rect x="15.2" y="14.6" width="2.3" height="2.4" rx="0.5" fill="#F2F5FB" fillOpacity="0.9" />
    </svg>
  );
});

export const ClaudeMark = memo(function ClaudeMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={CLAUDE_PATH} fill="#D97757" fillRule="evenodd" />
    </svg>
  );
});

export const AntigravityMark = memo(function AntigravityMark({ className }: MarkProps) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}l`} x1="0" y1="0" x2="0" y2="1">
          {ANTIGRAVITY_RAMPS.left.map((color, i) => (
            <stop key={color} offset={i / (ANTIGRAVITY_RAMPS.left.length - 1)} stopColor={color} />
          ))}
        </linearGradient>
        <linearGradient id={`${id}r`} x1="0" y1="0" x2="0" y2="1">
          {ANTIGRAVITY_RAMPS.right.map((color, i) => (
            <stop key={color} offset={i / (ANTIGRAVITY_RAMPS.right.length - 1)} stopColor={color} />
          ))}
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0.36" stopColor="#000" />
          <stop offset="0.64" stopColor="#fff" />
        </linearGradient>
        <mask id={`${id}m`}>
          <rect width="24" height="24" fill={`url(#${id}f)`} />
        </mask>
      </defs>
      <path d={ANTIGRAVITY_PATH} fill={`url(#${id}l)`} />
      <path d={ANTIGRAVITY_PATH} fill={`url(#${id}r)`} mask={`url(#${id}m)`} />
    </svg>
  );
});

export const CodexMark = memo(function CodexMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={OPENAI_BLOSSOM_PATH} fill="#19C37D" />
    </svg>
  );
});

export const OpenCodeMark = memo(function OpenCodeMark({
  className,
  lightSurface = false,
}: MarkProps & { lightSurface?: boolean }) {
  const outer = lightSurface ? "#1D1A18" : "#F4F2F0";
  const inner = lightSurface ? "#6E6760" : "#9E9791";
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d={OPENCODE_INNER_BLOCK_PATH} fill={inner} fillOpacity="0.85" />
      <path d={OPENCODE_OUTER_PATH} fill={outer} fillRule="evenodd" />
    </svg>
  );
});

export const PowerShellMark = memo(function PowerShellMark({
  className,
  lightSurface = false,
}: MarkProps & { lightSurface?: boolean }) {
  const stroke = lightSurface ? "#1A2FFB" : "#60A5FA";
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 7.5L10.5 12 5 16.5"
        stroke={stroke}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M12.5 17H19" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
});

export const AgentBrandMark = memo(function AgentBrandMark({
  agent,
  className,
  lightSurface = false,
}: {
  agent: AgentBrandId;
  className?: string;
  lightSurface?: boolean;
}) {
  switch (agent) {
    case "claude":
      return <ClaudeMark className={className} />;
    case "agy":
      return <AntigravityMark className={className} />;
    case "codex":
      return <CodexMark className={className} />;
    case "opencode":
      return <OpenCodeMark className={className} lightSurface={lightSurface} />;
    case "shell":
      return <PowerShellMark className={className} lightSurface={lightSurface} />;
  }
});
