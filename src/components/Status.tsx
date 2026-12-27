import { Check, CircleAlert, CircleDotDashed, GitCompareArrows } from "lucide-react";
import type { RunReport, ShotStatus } from "../shared/types";

export function StatusPill({
  status,
  label
}: {
  status: ShotStatus | RunReport["status"];
  label?: string;
}) {
  const normalized = status === "ready" ? "passed" : status;
  const Icon = normalized === "passed"
    ? Check
    : normalized === "changed"
      ? GitCompareArrows
      : normalized === "failed"
        ? CircleAlert
        : CircleDotDashed;
  const text = label ?? (
    normalized === "passed" ? "Matched"
      : normalized === "changed" ? "Changed"
        : normalized === "failed" ? "Failed"
          : "Not captured"
  );
  return (
    <span className={`status-pill status-pill--${normalized}`}>
      <Icon size={12} />
      {text}
    </span>
  );
}

export function ChangeMetric({ ratio }: { ratio: number }) {
  const percentage = ratio * 100;
  return (
    <span className={percentage > 0.5 ? "change-metric is-high" : "change-metric"}>
      {percentage < 0.001 ? "0.000" : percentage.toFixed(3)}%
    </span>
  );
}
