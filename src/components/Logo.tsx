export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? "logo logo--compact" : "logo"} aria-label="Repo Photoshoot">
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M20 3.5 28.2 8l7.3 5.8-.9 9.3-4.2 8.3-9.1 4.7-8.7-3.4-6.5-6.8-1.4-9.2L9.5 8z" />
        <circle cx="20" cy="20" r="7.2" />
        <path className="logo__aperture" d="M20 12.8 25.7 16 25.6 22.6 20 27.2 14.3 24 14.4 17.4z" />
      </svg>
      {!compact ? (
        <span>
          <strong>Repo</strong>
          <em>Photoshoot</em>
        </span>
      ) : null}
    </div>
  );
}
