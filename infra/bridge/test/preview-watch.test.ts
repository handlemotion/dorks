import { describe, expect, it } from "vite-plus/test";
import { PreviewWatch, type WatchedPreview } from "../src/preview-watch";

function watch() {
  const up = new Set<number>();
  const listed = new Map<number, string | undefined>();
  const state = { down: false };
  const w = new PreviewWatch({
    alive: async (port) => up.has(port),
    hide: async (ports) => {
      if (state.down) throw new Error("backend down");
      for (const p of ports) listed.delete(p);
    },
    show: async (p: WatchedPreview) => void listed.set(p.port, p.title),
    log: () => {},
  });
  const show = (port: number, title: string) => {
    up.add(port);
    listed.set(port, title);
    w.track({ port, title });
  };
  return { w, up, listed, show, state };
}

describe("preview watch", () => {
  it("takes down a dead server's preview after two sweeps, keeps the live one, and shows it again when it is back", async () => {
    const { w, up, listed, show } = watch();
    show(3000, "dev");
    show(4000, "docs");
    up.delete(3000);
    await w.sweep();
    expect([...listed.keys()]).toEqual([3000, 4000]);
    await w.sweep();
    expect([...listed.keys()]).toEqual([4000]);
    expect(w.isListed(3000)).toBe(false);
    up.add(3000);
    await w.sweep();
    expect(listed.get(3000)).toBe("dev");
    expect(w.isListed(3000)).toBe(true);
  });

  it("keeps a preview whose server only restarted", async () => {
    const { w, up, listed, show } = watch();
    show(3000, "dev");
    for (let i = 0; i < 3; i++) {
      up.delete(3000);
      await w.sweep();
      up.add(3000);
      await w.sweep();
    }
    expect(listed.has(3000)).toBe(true);
  });

  it("tries again when the backend could not be reached", async () => {
    const { w, up, listed, show, state } = watch();
    show(3000, "dev");
    up.delete(3000);
    state.down = true;
    await w.sweep();
    await w.sweep();
    expect(listed.has(3000)).toBe(true);
    state.down = false;
    await w.sweep();
    await w.sweep();
    expect(listed.has(3000)).toBe(false);
  });

  it("drops a stopped service's preview at once and does not show the port's next program", async () => {
    const { w, listed, show } = watch();
    show(3000, "dev");
    await w.gone(3000);
    expect(listed.has(3000)).toBe(false);
    await w.sweep(); // 3000 still answers: something else took it
    expect(listed.has(3000)).toBe(false);
  });
});
