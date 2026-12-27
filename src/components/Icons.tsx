import type { LucideIcon } from "lucide-react";

export function IconButton({
  icon: Icon,
  label,
  active,
  onClick,
  disabled,
  badge
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  badge?: string | number;
}) {
  return (
    <button
      type="button"
      className={`icon-button${active ? " is-active" : ""}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon size={19} strokeWidth={1.8} />
      {badge !== undefined ? <span className="icon-button__badge">{badge}</span> : null}
    </button>
  );
}
