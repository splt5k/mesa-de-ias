/** Mesa redonda com 3 nós (mesmo conceito de assets/icon.svg). */
export function Logo({ size = 64 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" role="img" aria-label="Mesa de IAs">
      <rect width="512" height="512" rx="112" fill="#12171f" />
      <rect x="8" y="8" width="496" height="496" rx="106" fill="none" stroke="#2a3445" strokeWidth="6" />
      <circle cx="256" cy="256" r="118" fill="#1e2632" stroke="#5b9bd5" strokeWidth="12" />
      <circle cx="256" cy="256" r="48" fill="#5b9bd5" />
      <g stroke="#5b9bd5" strokeWidth="8" strokeLinecap="round" opacity="0.85">
        <line x1="256" y1="208" x2="256" y2="110" />
        <line x1="297" y1="280" x2="382" y2="330" />
        <line x1="215" y1="280" x2="130" y2="330" />
      </g>
      <circle cx="256" cy="86" r="30" fill="#5fae7e" />
      <circle cx="402" cy="342" r="30" fill="#d9a441" />
      <circle cx="110" cy="342" r="30" fill="#a98bd6" />
    </svg>
  );
}
