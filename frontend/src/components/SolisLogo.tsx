export function SolisLogo({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="2" width="60" height="60" rx="15" fill="#1e1e1b" />
      <g stroke="#fbfbf9" strokeLinecap="round" strokeWidth="3.2" strokeOpacity="0.92">
        <line x1="32" y1="11" x2="32" y2="17" />
        <line x1="32" y1="47" x2="32" y2="53" />
        <line x1="11" y1="32" x2="17" y2="32" />
        <line x1="47" y1="32" x2="53" y2="32" />
        <line x1="17.2" y1="17.2" x2="21.4" y2="21.4" />
        <line x1="42.6" y1="42.6" x2="46.8" y2="46.8" />
        <line x1="46.8" y1="17.2" x2="42.6" y2="21.4" />
        <line x1="21.4" y1="42.6" x2="17.2" y2="46.8" />
      </g>
      <circle cx="32" cy="32" r="10.2" fill="#e60023" />
      <circle cx="29" cy="28.8" r="2.2" fill="#ffffff" fillOpacity="0.28" />
    </svg>
  );
}
