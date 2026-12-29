import type { SVGProps } from "react";

function IconFrame({ children, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function PlayIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M5.2 3 12.4 8 5.2 13Z" />
    </IconFrame>
  );
}

export function PauseIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M5.6 3.2v9.6M10.4 3.2v9.6" />
    </IconFrame>
  );
}

export function StepIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M4 3.2 10 8 4 12.8Z" />
      <path d="M12.2 3.2v9.6" />
    </IconFrame>
  );
}

export function ResetIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M4.2 5.4A4.6 4.6 0 1 0 8 3.4" />
      <path d="M9.9 2 8 3.4l1.9 1.4" />
    </IconFrame>
  );
}

export function ClearIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2.6" />
      <path d="M5.8 5.8 10.2 10.2M10.2 5.8 5.8 10.2" />
    </IconFrame>
  );
}

const SPEAKER_PATH = "M2.5 6.1h2l3.2-2.6v9l-3.2-2.6h-2z";

export function VolumeOnIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d={SPEAKER_PATH} />
      <path d="M9.8 5.8a3.1 3.1 0 0 1 0 4.4" />
      <path d="M11.4 4.1a5.5 5.5 0 0 1 0 7.8" />
    </IconFrame>
  );
}

export function VolumeOffIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d={SPEAKER_PATH} />
      <path d="M10 6.2 13.2 9.8M13.2 6.2 10 9.8" />
    </IconFrame>
  );
}

export function BloomIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <circle cx="8" cy="8" r="2.1" />
      <path d="M8 2.8v1.8M8 11.4v1.8M2.8 8h1.8M11.4 8h1.8" />
      <path d="M4.5 4.5 5.6 5.6M10.4 5.6l1.1-1.1M4.5 11.5l1.1-1.1M10.4 10.4l1.1 1.1" />
    </IconFrame>
  );
}

export function ShareIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <circle cx="12" cy="4" r="1.7" />
      <circle cx="4" cy="8" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <path d="M10.2 4.9 5.8 7.1M5.8 8.9l4.4 2.2" />
    </IconFrame>
  );
}

export function CameraIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <rect x="2" y="4.6" width="12" height="8.4" rx="2" />
      <path d="M5.6 4.6 6.5 3h3l.9 1.6" />
      <circle cx="8" cy="8.8" r="2.5" />
    </IconFrame>
  );
}

export function PrevIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M10 3.2 5.2 8l4.8 4.8" />
    </IconFrame>
  );
}

export function NextIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M6 3.2 10.8 8 6 12.8" />
    </IconFrame>
  );
}

export function SearchIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <circle cx="7" cy="7" r="4.3" />
      <path d="M10.1 10.1 13.2 13.2" />
    </IconFrame>
  );
}

export function PourIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M4.3 2.2 8.8 4.3 6.7 8.8 2.2 6.7Z" />
      <path d="M9.6 4.8c1.5 1.7 1.6 3.4.8 4.8" />
      <path d="M10.9 10.4s1 1.3 1 2a1 1 0 0 1-2 0c0-.7 1-2 1-2Z" />
    </IconFrame>
  );
}

export function FillIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M2.8 6.6v4.9a2 2 0 0 0 2 2h6.4a2 2 0 0 0 2-2V6.6" />
      <path d="M4.8 10.8h6.4" />
      <path d="M8 1.9v3.4M6.4 3.7 8 5.3l1.6-1.6" />
    </IconFrame>
  );
}

export function SprayIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M2.2 6.3h2.4l1.8 1.1v1.2l-1.8 1.1H2.2z" />
      <path d="M8 8h.7M10.4 8h.7M12.8 8h.7" />
      <path d="M8 6.7l.6-.4M10.1 5.2l.6-.4M12.2 3.7l.6-.4" />
      <path d="M8 9.3l.6.4M10.1 10.8l.6.4M12.2 12.3l.6.4" />
    </IconFrame>
  );
}

export function EraseIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M9.7 2.2 13.3 5.8 7.4 11.7 3.8 8.1Z" />
      <path d="M7.9 4 11.5 7.6" />
      <path d="M7.2 13.3h6.1" />
    </IconFrame>
  );
}

export function HeatIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M8 2.2c2 2.2 3.6 3.9 3.6 6.2a3.6 3.6 0 0 1-7.2 0c0-1.4.7-2.4 1.6-3.5.2 1 .6 1.7 1.2 2.2.8-1.8.8-3.4.8-4.9Z" />
    </IconFrame>
  );
}

export function CoolIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M2.8 8h10.4M5.4 3.5l5.2 9M10.6 3.5l-5.2 9" />
      <path d="M12 6.6 11.2 8l.8 1.4M4 6.6 4.8 8 4 9.4" />
      <path d="M8.8 12.2 9.6 10.8h1.6M8.8 3.8 9.6 5.2h1.6" />
      <path d="M4.8 10.8 6.4 10.8 7.2 12.2M4.8 5.2 6.4 5.2 7.2 3.8" />
    </IconFrame>
  );
}

export function ArcIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M9.3 2.1 3.5 8.8h3.7l-.6 5.1 5.8-6.7H8.7l.6-5.1Z" />
    </IconFrame>
  );
}

export function VortexIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M8.9 8C8.9 8.45 8.85 9.7 8 9.7 7.15 9.7 5.5 9.25 5.5 8 5.5 6.75 6.35 4.7 8 4.7 9.65 4.7 12.2 5.9 12.2 8 12.2 10.1 10.5 13 8 13" />
    </IconFrame>
  );
}

export function PipetteIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <IconFrame {...props}>
      <path d="M8.2 5.8 10.2 3.8a1.5 1.5 0 0 1 2 2l-2 2Z" />
      <path d="M3.7 11.3 8.7 6.3M4.7 12.3 9.7 7.3" />
      <path d="M2.8 13.2 3.7 11.3 4.7 12.3Z" />
    </IconFrame>
  );
}
