import type { SessionPackLabel } from "@gestion-clases/core";

/** Short badge text for a calendar card, e.g. "4/10" or "5-6/10" for a class spanning two slots. */
export function formatBonoBadge(label: SessionPackLabel | undefined): string {
  if (!label) return "Fuera de bono";
  const { positionStart, positionEnd, pack } = label;
  const position = positionStart === positionEnd ? `${positionStart}` : `${positionStart}-${positionEnd}`;
  return `${position}/${pack.classesAmount}`;
}
