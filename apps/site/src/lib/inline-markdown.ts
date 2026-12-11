// The little markdown a release note carries, as HTML: links, inline code and bold, with everything else escaped. Paragraphs
// (blank lines) become <p>. Release notes come from apps/desktop/CHANGELOG.md, which this repository writes.

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(text: string): string {
  return escape(text)
    .replace(/`([^`]+)`/g, '<code class="rounded bg-neutral-100 px-1 py-px font-mono text-[0.9em]">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a class="underline decoration-neutral-300 underline-offset-2 hover:decoration-current" href="$2">$1</a>');
}

/** `markdown`'s paragraphs as HTML. */
export function paragraphs(markdown: string): string {
  return markdown
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${inline(p.replace(/\s*\n\s*/g, " "))}</p>`)
    .join("");
}
