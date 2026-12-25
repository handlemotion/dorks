import { useColorScheme } from "react-native";

// DESIGN.md on a phone: flat pages, no shadows, hairlines only where fill cannot separate, 6px controls; the floating chrome is glass
// (Glass.tsx) and keeps its own round shapes. Only 400 and 500 weights: hierarchy comes from size, colour
// and spacing, never a heavy weight. The theme follows the phone's light or dark setting.

const light = {
  /** The desktop's app shell behind the sidebar and the White Island (--app). */
  shell: "#f1f2f1",
  /** The main thread island: clean off-white canvas under the top atmospheric gradient. */
  island: "#f1f2f1",
  /** Transparent island colour for Eevee-style TopFade gradient stops. */
  islandClear: "rgba(241,242,241,0)",
  /** Solid circular header button fill over the chat, mixed with the island so messages do not show through. */
  headerButtonBg: "#e6e7e6",
  /** The hairline border around the White Island (--surface-line). */
  islandBorder: "#e2e2e2",
  /** The solid composer surface inside the island. */
  composerSurface: "#ffffff",
  background: "#f2f2f2",
  /** A raised card on the page: grouped rows, merge card. */
  card: "#ffffff",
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
  /** The bundled conversation's page inside the island. */
  thread: "#f1f2f1",
  border: "#e2e2e2",
  subtle: "#a6a6a6",
  primary: "#1d72e8",
  primaryButton: "#1a7ef5",
};

const dark: typeof light = {
  shell: "#000000",
  island: "#0a0a0a",
  islandClear: "rgba(10,10,10,0)",
  headerButtonBg: "#1c1c1e",
  islandBorder: "rgba(255,255,255,0.09)",
  composerSurface: "#161616",
  background: "#000000",
  card: "#111111",
  text: "#fafafa",
  muted: "#888888",
  hairline: "rgba(255,255,255,0.08)",
  fill: "rgba(255,255,255,0.06)",
  selected: "rgba(255,255,255,0.1)",
  activeTab: "#18181a",
  brand: "#3b6be8",
  onBrand: "#ffffff",
  merge: "#6670e0",
  danger: "#f87171",
  open: "#3fb950",
  merged: "#a371f7",
  closed: "#f85149",
  draft: "#888888",
  surface: "#0a0a0a",
  thread: "#0a0a0a",
  border: "rgba(255,255,255,0.1)",
  subtle: "#666666",
  primary: "#1d72e8",
  primaryButton: "#1a7ef5",
};

export type Colors = typeof light;

export const radius = { control: 6 };
export const composerControl = { height: 32, sendWidth: 40, target: 44 };
/** Inter, loaded in the root layout (sign-in uses it, as Wok's app does). */
export const fonts = { regular: "Inter_400Regular", medium: "Inter_500Medium" };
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
