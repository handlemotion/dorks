import { defineConfig } from "vite-plus";

// pack: `vp pack` builds dist/ for npm (one module per source file), for no particular runtime: the Dorks Cloud Worker imports it too.
export default defineConfig({
  pack: {
    entry: [
      "src/index.ts",
      "src/claudeModels.ts",
      "src/dorkVoice.ts",
      "src/messageContext.ts",
      "src/prFacts.ts",
      "src/s2.ts",
      "src/s2Reader.ts",
      "src/s2Records.ts",
      "src/s2Writer.ts",
      "src/inputs.ts",
      "src/roster.ts",
    ],
    platform: "neutral",
    unbundle: true,
    dts: true,
    clean: true,
  },
});
