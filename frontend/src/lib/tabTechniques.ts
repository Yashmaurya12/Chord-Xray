export const TAB_TECHNIQUES = ["bend", "slide", "hammer-on", "pull-off"] as const;
export type TabTechnique = typeof TAB_TECHNIQUES[number];

export function parseTabTechnique(value: unknown): TabTechnique | null | undefined {
  if (value === "") return null;
  return typeof value === "string" && TAB_TECHNIQUES.includes(value as TabTechnique)
    ? value as TabTechnique : undefined;
}
