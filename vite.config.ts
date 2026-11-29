import { defineConfig } from "vite-plus";

// Shared lint and format settings for the whole workspace (`vp check`, `vp lint`, `vp fmt` run from the root).
export default defineConfig({
  // House style: 200 columns everywhere; Markdown and MDX (hand-wrapped prose) are left alone; the web app and @dorks/ui without semicolons (web also with single quotes).
  // The shadcn / AI Elements files in packages/ui are installed by the shadcn CLI and overwritten on every update, so they stay as published.
  fmt: {
    printWidth: 200,
    ignorePatterns: ["**/*.md", "**/*.mdx", "packages/ui/src/components/ui/**", "packages/ui/src/components/ai-elements/**", "**/*.gen.ts", "**/dist/**"],
    overrides: [
      { files: ["apps/web/**"], options: { singleQuote: true, semi: false } },
      { files: ["packages/ui/**"], options: { semi: false } },
    ],
  },
  lint: {
    // @shadcn/lint (https://github.com/shadcn-ui/lint): design-system rules whose errors name the fix. Components come from @dorks/ui, the theme from @dorks/ui/styles.css.
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }, "@shadcn/lint"],
    settings: { shadcn: { ui: "@dorks/ui", themeImports: ["^@dorks/ui/"], note: "Design rules: DESIGN.md and packages/ui/README.md." } },
    // complexity (max 20) is an error: split branchy code into named helpers or handler maps rather than disabling it.
    // shadcn/no-unknown-classes catches classes Tailwind generates nothing for (typos); the allow list is plain-CSS and selector hooks.
    rules: {
      complexity: "error",
      "vite-plus/prefer-vite-plus-imports": "error",
      "shadcn/no-unknown-classes": [
        "error",
        { allow: ["app-main", "app-backdrop", "ma-play", "cn-markdown", "toaster", "dialog-body", "dorks-mark-*", "dork-flap", "animate-in", "fade-in-*", "slide-in-from-*"] },
      ],
    },
    overrides: [
      // React Native has no Tailwind; the shadcn / AI Elements files stay as published.
      { files: ["apps/mobile/**", "packages/ui/src/components/ui/**", "packages/ui/src/components/ai-elements/**"], rules: { "shadcn/no-unknown-classes": "off" } },
    ],
    ignorePatterns: ["**/dist/**", "**/node_modules/**", "**/*.gen.ts"],
    // typeCheck stays off: each package type-checks itself with its own tsconfig (`pnpm typecheck`); one shared program mixes DOM, Bun and Workers globals.
    options: { typeAware: true },
  },
});
