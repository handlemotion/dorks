import { useColorScheme } from "react-native";

// DESIGN.md on a phone: flat pages, no shadows, hairlines only where fill cannot separate, 6px controls; the floating chrome is glass
// (Glass.tsx) and keeps its own round shapes. 400 and 500 weights, with 600 for a name and 700 for the inbox's large title, as iOS
// sets them. The theme follows the phone's light or dark setting.

const light = {
  background: "#fafafa",
  /** A raised card on the page: the merge card. */
  card: "#f5f5f5",
  text: "#0a0a0a",
  muted: "#737373",
  hairline: "rgba(0,0,0,0.06)",
  fill: "rgba(0,0,0,0.04)",
  selected: "rgba(0,0,0,0.07)",
  activeTab: "#e9e9e9",
  brand: "#3b6be8",
  onBrand: "#ffffff",
  /** The slide-to-merge knob. */
  merge: "#6670e0",
  danger: "#dc2626",
  open: "#1a7f37",
  merged: "#8250df",
  closed: "#cf222e",
  draft: "#737373",
  /** Opaque raised controls, including the composer and sign-in fields. */
  surface: "#ffffff",
  /** The bundled conversation's page (apps/web's --background), under the home indicator. */
  thread: "#ffffff",
  border: "#e8e8e8",
  subtle: "#a6a6a6",
  primary: "#1d72e8",
  primaryButton: "#1a7ef5",
};

const dark: typeof light = {
  background: "#0a0a0a",
  card: "#1f1f1f",
  text: "#fafafa",
  muted: "#a1a1a1",
  hairline: "rgba(255,255,255,0.07)",
  fill: "rgba(255,255,255,0.06)",
  selected: "rgba(255,255,255,0.1)",
  activeTab: "#222222",
  brand: "#3b6be8",
  onBrand: "#ffffff",
  merge: "#6670e0",
  danger: "#f87171",
  open: "#3fb950",
  merged: "#a371f7",
  closed: "#f85149",
  draft: "#a1a1a1",
  surface: "#171717",
  thread: "#0a0a0a",
  border: "rgba(255,255,255,0.1)",
  subtle: "#737373",
  primary: "#1d72e8",
  primaryButton: "#1a7ef5",
};

export type Colors = typeof light;

export const radius = { control: 6 };
export const composerControl = { height: 32, sendWidth: 40, target: 44 };
/** Inter, loaded in the root layout (sign-in uses it, as Wok's app does). */
export const fonts = { regular: "Inter_400Regular", medium: "Inter_500Medium", semibold: "Inter_600SemiBold" };
export const type = { message: 16, ui: 15, small: 13, mono: "Menlo" };

export function useColors(): Colors {
  return useColorScheme() === "dark" ? dark : light;
}

export function useIsDark(): boolean {
  return useColorScheme() === "dark";
}

/** A pull request's state colour, as everywhere in Dorks: open green, draft grey, merged violet, closed red; unknown is grey. */
export function prColor(c: Colors, state: "open" | "merged" | "closed" | undefined, draft?: boolean): string {
  if (state === "merged") return c.merged;
  if (state === "closed") return c.closed;
  if (state === "open") return draft ? c.draft : c.open;
  return c.draft;
}
