// The screens UI workers keep shooting. Each scenario names its deep link (a hash route of the web app), what must be on screen
// before the shot, and optionally a few steps that take more shots along the way (`shot('typing')` → composer-typing-*.png).
// Every run seeds the same mock data first (seed below), so the sidebar and threads look the same whichever scenarios run.
//
// Add one: { name, about, path: (ids) => '/route?…', ready: <target>, run?: async (page, shot, ids) => {…} }
// A target is a CSS selector, { text: 'exact text' }, { has: 'part of a text' } or { label: 'aria-label, placeholder or title' }
// or { before: 'aria-label' } (the control just before that one)
// (scripts/shots/chrome.mjs, find). page has click, hover, type, press, waitFor and settle. run's last argument calls the mock's API.

export const scenarios = [
  {
    name: "dork",
    about: "A dork's thread (Dove): messages, its crew in the details panel",
    path: (ids) => `/dorks?dork=${ids.dove}`,
    ready: { has: "Ship invoices this week" },
  },
  {
    name: "ios-simulator",
    about: "The iPhone right panel showing the real-life-sized iOS Simulator in Chat details",
    path: () => "/dev/chat",
    ready: { label: "Search PRs, artifacts and tools" },
    run: async (page, shot) => {
      await page.click({ text: "iPhone" });
      await page.waitFor({ has: "iPhone 18 Pro" });
      await page.settle();
      await shot("panel");
    },
  },
  {
    name: "worker-turn",
    about: "A worker thread in the middle of a long turn (tool calls streaming, the header clock running)",
    path: (ids) => `/dorks?dork=${ids.marathon}`,
    ready: { has: "Reading the code before I change anything" },
  },
  {
    name: "composer",
    about: "A worker's composer: idle, with a draft typed, and the @ menu open",
    path: (ids) => `/dorks?dork=${ids.pr}`,
    ready: "textarea",
    run: async (page, shot) => {
      await shot("idle");
      await page.type("textarea", "Make the send button match the desktop one");
      await shot("typing");
      await page.type(null, " @");
      await page.waitFor("[role=listbox], [cmdk-list]");
      await shot("mention");
    },
  },
  {
    name: "mention-refs",
    about: "The @ menu with Dorks, Workers and Repos; the # menu with pull requests; a draft with a PR chip and a repo chip; the sent message's references",
    path: (ids) => `/dorks?dork=${ids.pr}`,
    ready: "textarea",
    run: async (page, shot, ids, width) => {
      // `/` at the start still offers the agent's commands and skills.
      await page.type("textarea", "/");
      await page.waitFor("[data-testid=composer-menu] [data-value^='cmd:']");
      await page.settle();
      await shot("slash");
      await page.press("Backspace");
      await page.type("textarea", "Review ");
      await page.type(null, "@");
      await page.waitFor("[data-testid=composer-menu] [data-value^='repo:']");
      await page.settle();
      // With nothing typed after the @, the sections come in this order.
      const order = await page.eval(() => [...document.querySelectorAll("[data-testid=composer-menu] [cmdk-group-heading]")].map((h) => h.textContent));
      if (order.slice(0, 3).join(",") !== "Dorks,Workers,Repos" || order.includes("Pull requests")) throw new Error(`sections: ${order}`);
      await shot("menu");
      // Pull requests have their own key.
      await page.press("Backspace");
      await page.type(null, "#");
      await page.waitFor("[data-testid=composer-menu] [data-value^='pr:']");
      await page.settle();
      await shot("prs");
      await page.click("[data-testid=composer-menu] [data-value^='pr:']");
      await page.type(null, "against ");
      await page.type(null, "@web");
      await page.waitFor("[data-testid=composer-menu] [data-value='repo:acme/web']");
      // The rows settle as the query grows letter by letter: click once they stop moving.
      await page.settle();
      await page.click("[data-testid=composer-menu] [data-value='repo:acme/web']");
      await page.waitFor("[data-testid=mention-chip]");
      await page.settle();
      await shot("draft");
      await page.press("Enter");
      await page.waitFor("[data-testid=reference][data-kind=repo]");
      await page.settle();
      await shot("sent");
      // The PR chip opens its tab in Chat details (shown beside the thread on wide windows only).
      if (width < 1024) return;
      await page.click({ text: "New tab" });
      await page.waitFor({ label: "Search PRs, artifacts and tools" });
      await page.click("[data-testid=reference][data-kind=github][href$='/pull/7']");
      await page.waitFor({ text: "Squash and merge" });
      await page.settle();
      await shot("opened");
    },
  },
  {
    name: "composer-busy",
    about: "A worker's composer mid-turn: Enter sends now (the message shows in the thread), ⌥ Enter queues (the row above the box)",
    path: (ids) => `/dorks?dork=${ids.marathon}`,
    ready: { has: "Reading the code before I change anything" },
    // ⌥ Enter first: the mock agent ends its turn soon after a message reaches it, and a message to an idle agent is sent, not queued.
    run: async (page, shot) => {
      await page.waitFor({ label: "Enter to send now, Alt Enter to queue" }); // the placeholder while the agent works
      await shot("busy");
      await page.type("textarea", "Then write up what you found");
      await page.press("Enter", { alt: true });
      await page.waitFor("[data-queue]");
      await page.settle();
      await shot("queued");
      await page.type("textarea", "Also check the retry path");
      await page.press("Enter");
      await page.waitFor({ has: "Also check the retry path" });
      await shot("sent");
    },
  },
  {
    name: "messages-in-a-row",
    about: "Two messages sent one after the other to a working worker, its right panel closed: the bubbles sit 8px apart, and the header's two buttons side by side",
    path: (ids) => `/dorks?dork=${ids.marathon}`,
    widths: [1440],
    ready: { has: "Reading the code before I change anything" },
    run: async (page, shot) => {
      // A slow connection: the second goes out before the agent answers the first.
      await page.cdp("Network.enable");
      await page.cdp("Network.emulateNetworkConditions", { offline: false, latency: 4000, downloadThroughput: -1, uploadThroughput: -1 });
      const texts = ["Also check the retry path", "And the header buttons while you are there"];
      for (const text of texts) {
        await page.type("textarea", text);
        await page.press("Enter");
        await page.waitFor({ has: text });
      }
      await page.settle();
      const gap = await page.eval((texts) => {
        const [a, b] = texts.map((t) => [...document.querySelectorAll("[data-own-bubble]")].find((e) => e.textContent.includes(t)).getBoundingClientRect());
        return Math.round(b.top - a.bottom);
      }, texts);
      if (gap !== 8) throw new Error(`the two messages are ${gap}px apart, not 8`);
      await shot();
    },
  },
  {
    name: "send-status",
    about:
      "A message you send: its final colour at once with nothing beside it, then hovered while the server has not got it (clock), once it has (check), once the agent read it (double check), and one that failed",
    path: (ids) => `/dorks?dork=${ids.pip}`,
    widths: [1440],
    ready: "nav[aria-label=App]",
    run: async (page, shot, ids, width, api) => {
      // A sleeping dork: the server takes a message at once, and the agent reads it once its box wakes (the mock's WAKE_MS later).
      const { id } = await api("POST", "/api/dorks", { title: "Wren", mode: "nerd", faceSeed: "wren", message: "Rest a while [mock: sleep]" });
      const end = Date.now() + 20000;
      while ((await api("GET", "/api/dorks")).find((d) => d.id === id)?.state !== "sleeping") {
        if (Date.now() > end) throw new Error("Wren never fell asleep");
        await new Promise((r) => setTimeout(r, 100));
      }
      const root = await page.eval(() => location.href.split("#")[0]);
      await page.goto(`${root}#/dorks?dork=${id}`);
      await page.waitFor("textarea");
      await page.settle();
      const net = (conditions) => page.cdp("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, ...conditions });
      await page.cdp("Network.enable");
      const text = "Can you check the invoice totals before Friday?";
      // The toolbar over a hovered message. Headless Chrome has no (hover: hover), so it is shown the way a keyboard shows it (focus
      // inside the message, the same rail), then waits out its 150 ms fade.
      const hovered = async () => {
        await page.eval((t) => {
          const h = [...document.querySelectorAll("[data-testid=hover-actions]")].find((e) => e.textContent.includes(t));
          if (!h) return;
          h.tabIndex = -1;
          h.focus();
        }, text);
        await new Promise((r) => setTimeout(r, 400));
      };
      // This message's status, as its toolbar shows it.
      const reaches = async (delivery, ms = 15000) => {
        const end = Date.now() + ms;
        const now = () =>
          page.eval((t) => [...document.querySelectorAll("[data-testid=hover-actions]")].find((e) => e.textContent.includes(t))?.querySelector("[data-delivery]")?.dataset.delivery, text);
        while ((await now()) !== delivery) {
          if (Date.now() > end) throw new Error(`the message never reached ${delivery} (it is ${await now()})`);
          await new Promise((r) => setTimeout(r, 100));
        }
      };
      // A slow network: the server has not answered yet.
      await net({ latency: 4000 });
      await page.type("textarea", text);
      await page.press("Enter");
      await page.waitFor({ text });
      await page.mouse("mouseMoved", 700, 40);
      await shot("just-sent");
      await reaches("sending", 1000);
      await hovered();
      await shot("sending");
      await net({});
      await reaches("sent");
      await hovered();
      await shot("sent");
      await reaches("read");
      await hovered();
      await shot("read");
      // No network at all: the send fails, and only then does the message look different (Not Sent, Retry, Delete).
      await net({ offline: true });
      await page.type("textarea", "And the tax lines too");
      await page.press("Enter");
      await page.waitFor("[data-send-state=failed]", 15000);
      await page.eval(() => document.activeElement?.blur());
      await net({});
      await page.mouse("mouseMoved", 700, 40);
      await shot("failed");
    },
  },
  {
    name: "new-session",
    about: "New worker page: the dimmed New session header, centred text-only heading, composer with metadata below, right panel open, and project menu open",
    path: () => "/dorks",
    ready: "textarea",
    run: async (page, shot) => {
      await shot("idle");
      await page.click({ label: "Show chat details" });
      await page.settle();
      await shot("details");
      await page.click({ label: "Hide chat details" });
      await page.settle();
      await page.click("[data-testid=location-menu]");
      await page.waitFor("[role=menu]");
      await page.settle();
      await shot("location");
      await page.press("Escape");
      await page.settle();
      await page.click("[data-testid=environment]");
      await page.waitFor("[cmdk-list]");
      await page.settle();
      await shot("project");
      // Picking from the menu closes it and leaves the choice in the row.
      await page.click("[data-value='acme/demo']");
      await page.waitFor({ label: "Environment: acme/demo" });
      await page.settle();
      await shot("picked");
      // The suggestions are about a repository: No project has none.
      await page.click("[data-testid=environment]");
      await page.waitFor("[cmdk-list]");
      await page.type(null, "no project");
      await page.click("[data-value=no-project]");
      await page.waitFor({ label: "Environment: No project" });
      await page.settle();
      if (await page.eval(() => !!document.querySelector("[aria-label=Suggestions]"))) throw new Error("No project still shows repository suggestions");
      await shot("no-project");
    },
  },
  {
    name: "settings-connections",
    about: "Settings › Connections",
    path: () => "/settings/connections",
    ready: { text: "Connections" },
  },
  {
    name: "boat-revoked",
    about: "Settings › Machine's Boat row: a renewal that failed while still connected, then Boat refusing the sign-in (when, why, Reconnect)",
    path: () => "/settings/machine",
    ready: { text: "Boat" },
    run: async (page, shot, ids, width, api) => {
      await api("POST", "/api/boat/mock-failing");
      await page.waitFor({ has: "Last renewal failed" });
      await page.settle();
      await shot("failing");
      await api("POST", "/api/boat/mock-revoked");
      await page.waitFor({ has: "Boat disconnected Dorks" });
      await page.settle();
      await shot("revoked");
    },
  },
  {
    name: "sidebar",
    about: "The sidebar with several dorks and workers on two builds (opened from the menu button at phone width)",
    path: (ids) => `/dorks?dork=${ids.juno}`,
    ready: { has: "Keep the onboarding flow fast" },
    run: async (page, shot, ids, width) => {
      if (width < 768) await page.click("[data-sidebar=trigger]");
      await page.waitFor("nav[aria-label=App]");
      await shot();
    },
  },
  {
    name: "sidebar-collapsed",
    about: "The sidebar collapsed from its toggle opposite the org switcher, then opened again from the page's corner",
    path: (ids) => `/dorks?dork=${ids.juno}`,
    widths: [1440],
    ready: { has: "Keep the onboarding flow fast" },
    run: async (page, shot) => {
      await page.click("[data-sidebar=trigger]");
      await page.settle();
      await shot();
      await page.click("[data-sidebar=trigger]");
      await page.waitFor("[data-sidebar-panel] nav[aria-label=App]");
      await page.settle();
      await shot("reopened");
    },
  },
  {
    name: "relaunch",
    about: "Juno picked in the profiles bar, then the app opened again at its bare start URL (a restart or an update's relaunch)",
    path: (ids) => `/dorks?dork=${ids.juno}`,
    ready: { has: "Keep the onboarding flow fast" },
    run: async (page, shot, ids) => {
      await page.settle();
      // A launch loads index.html with no route: the app reopens the dork and chat it remembered.
      const root = await page.eval(() => location.href.split("#")[0]);
      await page.goto(root);
      await page.waitFor({ has: "Keep the onboarding flow fast" });
      const at = await page.eval(() => location.hash);
      if (!at.includes(ids.juno)) throw new Error(`reopened on ${at}, not Juno`);
      await shot();
    },
  },
  {
    name: "pr",
    about: "A worker's pull request panel (checks, the merge button) beside its thread",
    path: (ids) => `/dorks?dork=${ids.pr}`,
    // The details panel shows beside the thread on wide windows only.
    widths: [1440],
    ready: { text: "Squash and merge" },
  },
  {
    name: "panel-scroll",
    about: "A worker's right panel (the demo's, in a short window) at rest and scrolled: it fades under the tab bar as the thread does",
    path: () => "/dev/chat?worker=1",
    widths: [1440],
    ready: "[data-details-panel] [data-top-fade]",
    run: async (page, shot, ids, width) => {
      await page.size(width, 400);
      await page.eval(() => [...document.querySelectorAll("[data-details-panel] [role=tab]")].find((tab) => tab.textContent.includes("#142")).click());
      const scrollTo = async (top) => {
        const at = await page.eval((top) => {
          const panel = document.querySelector("[data-details-panel] [data-top-fade]").previousElementSibling;
          panel.scrollTop = top;
          return panel.scrollTop;
        }, top);
        if (at !== top) throw new Error(`the panel scrolled to ${at}, not ${top}`);
        await page.settle();
      };
      await page.settle();
      await shot("rest");
      await scrollTo(75);
      await shot("scrolled");
    },
  },
  {
    name: "thread-scroll",
    about: "A worker's thread scrolled up: messages fade under the header; the message index hides beside the open panel and shows once it is closed",
    path: (ids) => `/dorks?dork=${ids.pr}`,
    widths: [1440],
    ready: { text: "Squash and merge" },
    run: async (page, shot) => {
      for (const topic of ["header", "sidebar", "composer", "settings"]) {
        const text = `Check the ${topic} spacing on a narrow window. ${"Compare it with the page beside it and note what looks off. ".repeat(4)}`;
        await page.type("textarea", text);
        await page.press("Enter");
        await page.waitFor({ has: `Check the ${topic} spacing` });
      }
      const scrolled = async (indexShown) => {
        await page.settle();
        const index = await page.eval(() => {
          const view = document.querySelector("[data-slot=message-scroller-viewport]");
          view.scrollTop = 190;
          const toc = document.querySelector("[data-chat-toc]");
          return !!toc && getComputedStyle(toc).display !== "none";
        });
        if (index !== indexShown) throw new Error(`the message index is ${index ? "shown" : "hidden"}`);
        await page.settle();
      };
      await scrolled(false);
      await shot("panel");
      await page.click({ label: "Hide chat details" });
      await page.waitFor({ label: "Show chat details" });
      await scrolled(true);
      await shot("alone");
    },
  },
  {
    name: "dork-model",
    about: "A dork's Details › Model picker: Anthropic's models, Google's Connect, then Gemini once Google is connected, and the line while the switch waits",
    path: (ids) => `/dorks?dork=${ids.pip}`,
    widths: [1440],
    ready: "[data-dork-tabs]",
    run: async (page, shot, ids, width, api) => {
      await page.click("[data-dork-tabs] [role=tab]:last-child");
      await page.waitFor("section[aria-label='Runs on'] button");
      const open = async (tab) => {
        await page.click("section[aria-label='Runs on'] button");
        await page.waitFor("[data-testid=model-picker]");
        if (tab) await page.click(`[data-picker-tab=${tab}]`);
        await page.settle();
      };
      await open();
      await shot("anthropic");
      await page.press("Escape");
      await open("antigravity");
      await page.waitFor("[data-testid=picker-connect]");
      await shot("google-connect");
      await page.press("Escape");
      await api("PUT", "/api/settings", { antigravityToken: "mock" });
      await page.settle();
      await open("antigravity");
      await page.waitFor({ text: "Gemini Neon" });
      await shot("google");
      await page.click({ text: "Gemini Neon" });
      await page.waitFor({ has: "Switches to Gemini Neon on the next message" });
      await shot("pending");
    },
  },
  {
    name: "build-drift",
    about: "A build a merged lockfile left behind: Updating soon while the automatic rebuild waits, then Out of date once it failed",
    path: () => "/builds?build=build-web",
    widths: [1440],
    ready: { has: "Use for new workers" },
    run: async (page, shot, ids, width, api) => {
      await api("PATCH", "/api/builds/build-web", { mockDrift: "waiting" });
      await page.waitFor({ text: "Updating soon" });
      await page.settle();
      await shot("waiting");
      await api("PATCH", "/api/builds/build-web", { mockDrift: "failed" });
      await page.waitFor("[data-testid=auto-rebuild-failed]");
      await page.settle();
      await shot("failed");
    },
  },
  {
    name: "sleeping-dorks",
    about: "Three sleeping dorks and a sleeping worker: the grey asleep face in the sidebar, the Details header and on the worker's status line",
    path: (ids) => `/dorks?dork=${ids.juno}`,
    widths: [1440],
    ready: { has: "Keep the onboarding flow fast" },
    run: async (page, shot, ids, width, api) => {
      const names = ["Wren", "Finch", "Robin"];
      const made = [];
      for (const title of names) made.push((await api("POST", "/api/dorks", { title, mode: "nerd", faceSeed: title.toLowerCase(), message: "Rest a while [mock: sleep]" })).id);
      const worker = (await api("POST", "/api/dorks", { title: "Tidy the release notes", repo: "acme/web", faceSeed: "tidy", message: "Tidy the release notes [mock: sleep]" })).id;
      made.push(worker);
      const end = Date.now() + 20000;
      while (!(await api("GET", "/api/dorks")).filter((d) => made.includes(d.id)).every((d) => d.state === "sleeping")) {
        if (Date.now() > end) throw new Error("the dorks never fell asleep");
        await new Promise((r) => setTimeout(r, 100));
      }
      const root = await page.eval(() => location.href.split("#")[0]);
      await page.goto(`${root}#/dorks?dork=${made[0]}`);
      await page.waitFor({ has: "Rest a while" });
      await page.settle();
      await shot();
      await page.goto(`${root}#/dorks?dork=${worker}`);
      await page.waitFor("[data-testid=agent-status]");
      await page.settle();
      await shot("worker");
    },
  },
  {
    name: "image-album",
    about: "Images sent together: the owner's two (one wide and short, one square) and three, and a dork's five screenshots, each keeping its shape at one height per line",
    path: (ids) => `/dorks?dork=${ids.dove}`,
    ready: { has: "Ship invoices this week" },
    run: async (page, shot, ids, width, api) => {
      const shape = (label, w, h, fill) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${fill}"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" font-family="system-ui" font-size="${Math.round(Math.min(h / 6, w / 14))}" fill="#111">${label} ${w}×${h}</text></svg>`;
      const upload = async (...args) => `![${args[0]}](dorks-image:${(await api("POST", "/api/images", Buffer.from(shape(...args)), "image/svg+xml")).id})`;
      // Sent once: every width shoots the same mock.
      ids.album ??= (async () => {
        const two = [await upload("Banner", 1600, 400, "#fecaca"), await upload("Square", 800, 800, "#bbf7d0")];
        await api("POST", `/api/dorks/${ids.dove}/messages`, { text: `Two of them\n\n${two.join("\n\n")}` });
        const three = [await upload("Desktop", 1440, 900, "#c7d2fe"), await upload("Phone", 390, 844, "#fde68a"), await upload("Wide", 1200, 500, "#e9d5ff")];
        await api("POST", `/api/dorks/${ids.dove}/messages`, { text: `And three, send me the images after\n\n${three.join("\n\n")}` });
      })();
      await ids.album;
      await page.waitFor("[data-testid=dork-images] img");
      await new Promise((r) => setTimeout(r, 1500));
      await page.settle();
      // Every image on a line is as tall as the others, and none runs past its row.
      const bad = await page.eval(() =>
        [...document.querySelectorAll("[data-image-row]")].flatMap((row) => {
          const edge = row.getBoundingClientRect().right + 1;
          return [...row.children].flatMap((line) => {
            const boxes = [...line.children].map((c) => c.getBoundingClientRect());
            return boxes.filter((b) => Math.abs(b.height - boxes[0].height) > 1 || b.right > edge).map((b) => `${b.width}x${b.height}@${b.right}>${edge}`);
          });
        }),
      );
      if (bad.length) throw new Error(`uneven or overflowing images: ${bad}`);
      // A window that narrows takes the albums with it.
      if (width > 600) {
        await page.size(600, 900);
        await new Promise((r) => setTimeout(r, 500));
        const narrow = await page.eval(() => [...document.querySelectorAll("[data-image-row] img")].filter((i) => i.getBoundingClientRect().right > innerWidth).length);
        await page.size(width, 900);
        await new Promise((r) => setTimeout(r, 500));
        if (narrow) throw new Error(`${narrow} images ran past a narrowed window`);
      }
      // A trackpad scroll that starts over an image moves the thread, as it does anywhere else in it.
      const scroller = () =>
        page.eval(() => {
          const img = document.querySelector("[data-image-row] img");
          let el = img?.parentElement;
          while (el && !(getComputedStyle(el).overflowY === "auto" && el.scrollHeight > el.clientHeight)) el = el.parentElement;
          const box = img.getBoundingClientRect();
          return { top: el?.scrollTop ?? -1, room: el ? el.scrollHeight - el.clientHeight - el.scrollTop : 0, x: box.x + box.width / 2, y: box.y + box.height / 2 };
        });
      await page.eval(() => document.querySelector("[data-image-row]")?.scrollIntoView({ block: "center" }));
      await page.settle();
      const before = await scroller();
      const down = before.room > before.top;
      for (let i = 0; i < 6; i++) await page.wheel(before.x, before.y, 4, down ? 60 : -60);
      await new Promise((r) => setTimeout(r, 600));
      const after = await scroller();
      if (before.top < 0 || Math.abs(after.top - before.top) < 100) throw new Error(`a scroll over an image did not move the thread (${before.top} → ${after.top})`);
      await page.eval(() => document.querySelector("[data-image-row]")?.scrollIntoView({ block: "start" }));
      await page.settle();
      await shot("owner");
      await page.eval(() => document.querySelector("[data-testid=dork-images]")?.scrollIntoView({ block: "center" }));
      await page.settle();
      await shot("dork");
    },
  },
  {
    name: "forwarding",
    about: "A dork hands the owner's screenshot to a worker as they sent it (Forwarded to, and its 👍), hearts a thanks, then the worker's own chat (Forwarded by)",
    path: (ids) => `/dorks?dork=${ids.dove}`,
    ready: { has: "Ship invoices this week" },
    run: async (page, shot, ids, width, api) => {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="780" height="520" viewBox="0 0 390 260"><rect width="390" height="260" fill="#f5f5f4"/>' +
        '<text x="20" y="40" font-family="system-ui" font-size="18" font-weight="600" fill="#111">Invoice INV-2041</text>' +
        '<text x="20" y="72" font-family="system-ui" font-size="13" fill="#555">Total due</text><text x="20" y="98" font-family="system-ui" font-size="24" font-weight="600" fill="#111">€1,284.00</text>' +
        '<rect x="20" y="186" width="420" height="48" rx="12" fill="#2563eb"/><text x="190" y="216" font-family="system-ui" font-size="16" font-weight="600" fill="#fff">Pay now</text></svg>';
      // Sent once: every width shoots the same mock.
      ids.forwarded ??= (async () => {
        const { id } = await api("POST", "/api/images", Buffer.from(svg), "image/svg+xml");
        await api("POST", `/api/dorks/${ids.dove}/messages`, { text: `Pass this to whoever has billing: the Pay button runs off the screen on iPhone\n\n![iPhone](dorks-image:${id})` });
        await page.waitFor("[data-testid=forwarded-to]");
        await api("POST", `/api/dorks/${ids.dove}/messages`, { text: "Thanks!" });
      })();
      await ids.forwarded;
      await page.waitFor({ label: "Reacted ❤️" });
      await page.settle();
      await shot("dork");
      const to = await page.eval(() => document.querySelector("[data-testid=forwarded-to] [data-kind=worker]")?.textContent?.trim());
      const worker = (await api("GET", "/api/dorks")).find((d) => d.parentId === ids.dove && d.title === to);
      await page.goto((await page.eval(() => location.href)).replace(/dork=[^&]*/, `dork=${worker.id}`));
      await page.waitFor("[data-testid=forwarded-by]");
      await page.settle();
      await shot("worker");
    },
  },
  {
    name: "dork-done",
    about: "Mark done (⇧⌘E) on Pip, then Juno, of three dorks: each goes with no toast; on Dove, the last, the server refuses and the toast shows",
    path: (ids) => `/dorks?dork=${ids.pip}`,
    widths: [1440],
    ready: "nav[aria-label=App]",
    run: async (page, shot, ids, width, api) => {
      const live = async () => (await api("GET", "/api/dorks")).filter((d) => d.mode === "nerd" && !d.parentId).map((d) => d.title);
      const toasts = () => page.eval(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent));
      const done = async (id, title) => {
        await page.goto((await page.eval(() => location.href)).replace(/dork=[^&]*/, `dork=${id}`));
        await page.waitFor("nav[aria-label=App]");
        await page.settle();
        await page.press("KeyE", { ctrl: true, meta: true, shift: true });
        await page.settle();
        await new Promise((r) => setTimeout(r, 800));
        return { left: await live(), toasts: await toasts(), title };
      };
      await page.settle();
      await shot("before");
      for (const [id, title] of [
        [ids.pip, "Pip"],
        [ids.juno, "Juno"],
      ]) {
        const r = await done(id, title);
        if (r.left.includes(title)) throw new Error(`${title} was not marked done: ${JSON.stringify(r)}`);
        if (r.toasts.length) throw new Error(`a toast showed marking ${title} done: ${JSON.stringify(r.toasts)}`);
      }
      await shot("one-left");
      const last = await done(ids.dove, "Dove");
      if (!last.left.includes("Dove")) throw new Error("the last dork was marked done");
      if (!last.toasts.some((t) => t.includes("You need at least one dork"))) throw new Error(`no refusal toast: ${JSON.stringify(last.toasts)}`);
      await shot("last-refused");
    },
  },
  {
    name: "agent-attachments",
    about: "A worker final response renders shared links as inline icon + text references and moves screenshots cleanly to the bottom",
    path: (ids) => `/dorks?dork=${ids.pr}`,
    ready: { has: "Tighten the composer spacing" },
    run: async (page, shot, ids, width, api) => {
      ids.attachments ??= (async () => {
        await api("POST", `/api/dorks/${ids.pr}/messages`, { text: "Give me a messy attachments summary" });
        for (let i = 0; i < 60; i++) {
          const d = await api("GET", `/api/dorks/${ids.pr}`);
          if (d.state !== "working") break;
          await new Promise((r) => setTimeout(r, 100));
        }
        await api("POST", `/api/dorks/${ids.pr}/messages`, { text: "Give me a followup duplicate link update" });
        for (let i = 0; i < 60; i++) {
          const d = await api("GET", `/api/dorks/${ids.pr}`);
          if (d.state !== "working") break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })();
      await ids.attachments;
      await page.waitFor("[data-testid=agent-attachments] [data-testid=agent-image]");
      await page.waitFor({ has: "No action needed" });
      await new Promise((r) => setTimeout(r, 400));
      await page.settle();
      const check = await page.eval(() => {
        const cards = [...document.querySelectorAll("[data-testid=link-card]")];
        const refs = [...document.querySelectorAll("[data-testid=reference][data-kind=github]")];
        const imgWrap = document.querySelector("[data-testid=agent-attachments] [data-testid=agent-image]");
        const img = imgWrap?.querySelector("img");
        const preview = [...document.querySelectorAll("p")].find((p) => p.textContent?.includes("Preview:"));
        const imgBox = img?.getBoundingClientRect();
        return {
          cardCount: cards.length,
          refCount: refs.length,
          hasImg: Boolean(img),
          proseAboveImg: Boolean(imgBox && preview && preview.getBoundingClientRect().bottom <= imgBox.top + 1),
        };
      });
      if (check.cardCount !== 0) throw new Error(`expected 0 rich link cards, got ${check.cardCount}`);
      if (check.refCount < 1) throw new Error(`expected inline github reference for shared link, got ${check.refCount}`);
      if (!check.hasImg) throw new Error("expected bottom attachment image");
      if (!check.proseAboveImg) throw new Error("expected Preview prose strictly above the screenshot attachment");
      await page.eval(() => {
        const preview = [...document.querySelectorAll("p")].find((p) => p.textContent?.includes("Preview:"));
        preview?.scrollIntoView({ block: "center" });
      });
      await page.settle();
      await shot();
    },
  },
  {
    name: "shared-link-wrapping",
    about: "Shared links glued to text or on their own single-newline line render as separate paragraphs while inline sentence links stay inline",
    path: (ids) => `/dorks?dork=${ids.pr}`,
    ready: { has: "Tighten the composer spacing" },
    run: async (page, shot, ids, _width, api) => {
      ids.wrappedLinks ??= (async () => {
        await api("POST", `/api/dorks/${ids.pr}/messages`, { text: "Show wrapped shared links" });
        for (let i = 0; i < 60; i++) {
          const d = await api("GET", `/api/dorks/${ids.pr}`);
          if (d.state !== "working") break;
          await new Promise((r) => setTimeout(r, 100));
        }
      })();
      await ids.wrappedLinks;
      await page.waitFor({ has: "No action needed on PR #1" });
      await new Promise((r) => setTimeout(r, 300));
      await page.settle();
      const layout = await page.eval(() => {
        const ps = [...document.querySelectorAll("[data-slot=markdown] p")].map((p) => ({
          text: p.textContent?.trim() ?? "",
          refs: p.querySelectorAll("[data-testid=reference]").length,
        }));
        return ps.filter((p) => p.text.includes("#1") || p.text.includes("Followed by text") || p.text.includes("No action needed"));
      });
      await page.eval(() => {
        const p = [...document.querySelectorAll("[data-slot=markdown] p")].find((el) => el.textContent?.includes("No action needed on PR #1"));
        p?.scrollIntoView({ block: "center" });
      });
      await page.settle();
      console.log("shared-link-wrapping paragraphs:", JSON.stringify(layout));
      const find = (needle) => layout.find((p) => p.text.includes(needle));
      if (find("No action needed on PR #1")?.refs !== 0) throw new Error(`expected glued shared link separated from prose: ${JSON.stringify(layout)}`);
      if (find("Followed by text on the next line.")?.refs !== 0) throw new Error(`expected single-newline shared link separated from following text: ${JSON.stringify(layout)}`);
      if (find("PR #1 is merged. Waiting on CI.")?.refs !== 0) throw new Error(`expected single-newline shared link separated from preceding text: ${JSON.stringify(layout)}`);
      if (find("I opened")?.refs !== 1) throw new Error(`expected inline sentence shared link to stay inline: ${JSON.stringify(layout)}`);
      const soloRefs = layout.filter((p) => p.text === "octocat/Hello-World#1" && p.refs === 1);
      if (soloRefs.length !== 3) throw new Error(`expected 3 standalone shared-link paragraphs, got ${soloRefs.length}: ${JSON.stringify(layout)}`);
      await shot();
    },
  },
  {
    name: "new-session-parallax",
    about: "New worker page's dork balls with the cursor at the top left, then the bottom right: near balls move more than far ones",
    path: () => "/dorks",
    widths: [1440],
    ready: "[data-testid=dork-field]",
    run: async (page, shot) => {
      // Shots run with reduced motion, which holds the balls still: load the page again without it.
      const dark = await page.eval(() => matchMedia("(prefers-color-scheme: dark)").matches);
      await page.cdp("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
          { name: "prefers-reduced-motion", value: "no-preference" },
        ],
      });
      await page.cdp("Page.reload");
      await new Promise((done) => setTimeout(done, 1000));
      await page.waitFor("[data-testid=dork-field]");
      const moveTo = async (x, y) => {
        await page.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await new Promise((done) => setTimeout(done, 1500));
        return page.eval(() => [...document.querySelector("[data-testid=dork-field]").children].map((layer) => Math.round(new DOMMatrix(getComputedStyle(layer).transform).e)));
      };
      const left = await moveTo(20, 20);
      await shot("top-left");
      const right = await moveTo(1420, 880);
      await shot("bottom-right");
      const travel = right.map((x, i) => x - left[i]);
      if (!(travel[0] > 0 && travel[1] > travel[0] && travel[2] > travel[1])) throw new Error(`the depths moved ${travel}px`);
    },
  },
  {
    name: "new-dork-dice",
    about: "New dork's face, then eight rolls of its dice in a row (new-dork-dice-roll-1 to -8)",
    path: (ids) => `/dorks?dork=${ids.juno}`,
    ready: { label: "New dork" },
    run: async (page, shot) => {
      await page.click({ label: "New dork" });
      await page.waitFor("[data-testid=new-dork-face] svg");
      await shot("first");
      for (let i = 1; i <= 8; i++) {
        await page.click({ label: "Another face" });
        await page.settle();
        await shot(`roll-${i}`);
      }
    },
  },
  {
    name: "sidebar-peek",
    about: "The pinned sidebar, then collapsed, then peeking sidebar during entrance, settled and exit",
    path: (ids) => `/dorks?dork=${ids.marathon}`,
    ready: { has: "Reading the code before I change anything" },
    run: async (page, shot, _ids, width) => {
      if (width < 1024) return;
      const setMotion = async (motion) => {
        const dark = await page.eval(() => matchMedia("(prefers-color-scheme: dark)").matches || document.documentElement.classList.contains("dark"));
        await page.cdp("Emulation.setEmulatedMedia", {
          features: [
            { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
            { name: "prefers-reduced-motion", value: motion },
          ],
        });
        return dark;
      };
      await page.settle();
      await shot("pinned");
      // Collapse the sidebar.
      await page.click("[data-sidebar=trigger]");
      await page.eval(
        () =>
          new Promise((resolve, reject) => {
            const end = performance.now() + 10000;
            const check = () =>
              document.querySelector("[data-sidebar-peek]") ? resolve(true) : performance.now() > end ? reject(new Error("Timed out waiting for [data-sidebar-peek]")) : requestAnimationFrame(check);
            check();
          }),
      );
      await page.settle();
      const waitAndFreeze = async (targetState, atMs) =>
        page.eval(
          (state, ms) =>
            new Promise((resolve) => {
              const deadline = performance.now() + 800;
              const tick = () => {
                const peek = document.querySelector("[data-sidebar-peek]");
                const anims = peek ? peek.getAnimations() : [];
                if (peek?.dataset.state === state && (anims.length > 0 || performance.now() > deadline)) {
                  for (const a of anims) {
                    a.pause();
                    a.currentTime = ms;
                  }
                  const sb = peek.querySelector("[data-app-sidebar]");
                  const ps = getComputedStyle(peek);
                  const ss = sb ? getComputedStyle(sb) : null;
                  requestAnimationFrame(() =>
                    resolve({
                      state: peek.dataset.state,
                      opacity: ps.opacity,
                      translate: ps.translate,
                      visibility: ps.visibility,
                      peekBg: ps.backgroundColor,
                      sidebarBg: ss?.backgroundColor,
                      anims: anims.map((a) => a.transitionProperty),
                    }),
                  );
                  return;
                }
                requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            }),
          targetState,
          atMs,
        );
      // Enable transitions (shot() resets prefers-reduced-motion to reduce).
      const isDark = await setMotion("no-preference");
      // Hover the toggle to trigger peek, then freeze the entrance transition at 60ms.
      const toggle = await page.waitFor("[data-sidebar=trigger]");
      await page.mouse("mouseMoved", toggle.x, toggle.y);
      const enterSample = await waitAndFreeze("open", 60);
      await shot("enter", { motion: true });
      // Finish the entrance transition and wait for it to settle.
      await page.eval(() => {
        const peek = document.querySelector("[data-sidebar-peek]");
        for (const a of peek?.getAnimations() ?? []) a.finish();
      });
      await page.settle();
      const settledSample = await page.eval(() => {
        const peek = document.querySelector("[data-sidebar-peek]");
        const sb = peek?.querySelector("[data-app-sidebar]");
        const ps = peek ? getComputedStyle(peek) : null;
        const ss = sb ? getComputedStyle(sb) : null;
        return { state: peek?.dataset.state, opacity: ps?.opacity, translate: ps?.translate, peekBg: ps?.backgroundColor, sidebarBg: ss?.backgroundColor };
      });
      await shot("open", { motion: true });
      // Enable transitions again and move pointer away to trigger exit (PEEK_LINGER is 200ms).
      await setMotion("no-preference");
      await page.mouse("mouseMoved", 900, 400);
      const exitSample = await waitAndFreeze("closed", 60);
      await shot("exit", { motion: true });
      console.error(`sidebar-peek (${isDark ? "dark" : "light"}): enter=${JSON.stringify(enterSample)} open=${JSON.stringify(settledSample)} exit=${JSON.stringify(exitSample)}`);
    },
  },
  {
    name: "artifacts-previews",
    about: "Artifacts panel showing running preview tiles without live scaled iframes",
    path: () => "/dev/chat",
    widths: [1440],
    ready: { text: "New tab" },
    async run(page, shot) {
      await page.click({ text: "New tab" });
      await page.waitFor({ text: "Artifacts" });
      await page.click({ text: "Artifacts" });
      await page.waitFor({ text: "Running" });
      await page.settle();
      const iframes = await page.eval(() => document.querySelectorAll("iframe").length);
      console.error(`artifacts-previews: iframes=${iframes}`);
      await shot();
    },
  },
];

/**
 * The mock data every run starts from: three dorks (Dove hands its work to a crew), workers on the web and api builds, one worker that
 * opened a pull request and one in the middle of a long turn. Returns the ids the scenarios' links need.
 */
export async function seed(api) {
  const dorks = () => api("GET", "/api/dorks");
  const until = async (what, check) => {
    const end = Date.now() + 20000;
    for (;;) {
      const list = await dorks();
      if (check(list)) return list;
      if (Date.now() > end) throw new Error(`Seeding timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const builds = await api("GET", "/api/builds");
  const build = (name) => builds.find((b) => b.name === name)?.id;
  const create = (body) => api("POST", "/api/dorks", body).then((d) => d.id);
  const dove = await create({ title: "Dove", mode: "nerd", faceSeed: "dove", message: "Ship invoices this week: the table, the billing API and the page." });
  const juno = await create({ title: "Juno", mode: "nerd", faceSeed: "juno", message: "Keep the onboarding flow fast and fix what slows it down." });
  const pip = await create({ title: "Pip", mode: "nerd", faceSeed: "pip", message: "Introduce yourself" });
  await create({ mode: "code", repo: "acme/web", buildId: build("web"), message: "Fix the flaky checkout test on Safari" });
  await create({ mode: "code", repo: "acme/web", buildId: build("web"), message: "Dark mode for the settings pages" });
  await create({ mode: "code", repo: "acme/api", buildId: build("api"), message: "Rate-limit the public search endpoint" });
  const pr = await create({ mode: "code", repo: "acme/web", buildId: build("web"), message: "Tighten the composer spacing and open a pr" });
  const marathon = await create({ mode: "code", repo: "acme/web", buildId: build("web"), message: "Move the routes to the new loader, a marathon pass" });
  // Every turn but the marathon's ends by itself; the PR worker's turn opens its pull request as it ends.
  const ended = [dove, juno, pip, pr];
  await until("the seeded turns to end", (list) => ended.every((id) => list.find((d) => d.id === id)?.state !== "working") && list.find((d) => d.id === pr)?.prUrl);
  return { dove, juno, pip, pr, marathon };
}
