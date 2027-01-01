import { ChevronsUpDownIcon, FileTextIcon, GitPullRequestIcon, RefreshCwIcon, TerminalIcon } from "@dorks/ui/icons";
import { DorksLogo } from "@dorks/ui/dork-face";
import { DorkLoader } from "@dorks/ui/dork-loader";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@dorks/ui/select";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { authClient, CLOUD_URL } from "#/lib/cloud";

interface ConsentWorkspace {
  id: string;
  name: string;
  personal: boolean;
}

interface ConsentPayload {
  clientName: string;
  userEmail: string;
  orgs: ConsentWorkspace[];
  selectedOrgId: string;
  scope: string;
}

const SCOPES = [
  { icon: TerminalIcon, label: "Start, message, stop, and archive workers" },
  { icon: FileTextIcon, label: "Read worker status, transcripts, and answers" },
  { icon: GitPullRequestIcon, label: "List repositories and check live PR status" },
  { icon: RefreshCwIcon, label: "Stay connected when you are away" },
] as const;

const PREVIEW_DATA: ConsentPayload = {
  clientName: "Eevee",
  userEmail: "rodrigo@handlemotion.com",
  orgs: [
    { id: "org_hm", name: "Handlemotion", personal: false },
    { id: "org_p", name: "Rodrigo", personal: true },
  ],
  selectedOrgId: "org_hm",
  scope: "workers",
};

const isLoopback = () => window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";

const ISLAND =
  "flex flex-col divide-y divide-black/[0.07] overflow-hidden rounded-[12px] border border-black/[0.075] bg-surface dark:divide-white/[0.075] dark:border-white/[0.08] dark:bg-[oklch(0.255_0_0)]";

/**
 * dorks.build/oauth/consent: OAuth 2.1 consent screen for external MCP clients (Eevee, Claude, Cursor).
 * Follows handlemotion/wok's calm layout using Dorks' real SettingsKit islands, @dorks/ui Select and Central Icons,
 * and dorks.build's real pill auth buttons.
 */
export function OAuthConsent() {
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const preview = isLoopback() && params.get("preview") === "1";
  const session = authClient.useSession();
  const user = session.data?.user;

  const [data, setData] = useState<ConsentPayload | null>(preview ? PREVIEW_DATA : null);
  const [orgId, setOrgId] = useState(preview ? PREVIEW_DATA.selectedOrgId : "");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState<"approve" | "deny" | null>(null);

  useEffect(() => {
    if (preview) return;
    if (session.isPending) return;
    if (!user) {
      const next = window.location.pathname + window.location.search;
      window.location.replace(`/login?${new URLSearchParams({ next })}`);
      return;
    }
    let cancelled = false;
    fetch(`${CLOUD_URL}/v1/oauth/mcp/consent${window.location.search}`, { credentials: "include" })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as ConsentPayload & { error_description?: string; error?: { message?: string } | string };
        if (!res.ok) {
          const msg = body.error_description ?? (typeof body.error === "object" ? body.error?.message : body.error) ?? "Invalid authorization request.";
          throw new Error(msg);
        }
        if (cancelled) return;
        setData(body);
        setOrgId(body.selectedOrgId);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load authorization request.");
      });
    return () => {
      cancelled = true;
    };
  }, [preview, session.isPending, user]);

  const decide = async (decision: "approve" | "deny") => {
    if (preview || submitting) return;
    setSubmitting(decision);
    setError("");
    try {
      const res = await fetch(`${CLOUD_URL}/v1/oauth/mcp/consent`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          decision,
          orgId,
          client_id: params.get("client_id") ?? "",
          redirect_uri: params.get("redirect_uri") ?? "",
          response_type: params.get("response_type") ?? "",
          code_challenge: params.get("code_challenge") ?? "",
          code_challenge_method: params.get("code_challenge_method") ?? "",
          state: params.get("state") ?? "",
          scope: params.get("scope") ?? "",
          resource: params.get("resource") ?? "",
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { redirectUrl?: string; error_description?: string; error?: { message?: string } | string };
      if (!res.ok || !body.redirectUrl) {
        const msg = body.error_description ?? (typeof body.error === "object" ? body.error?.message : body.error) ?? "The request expired. Start the connection again.";
        throw new Error(msg);
      }
      window.location.replace(body.redirectUrl);
    } catch (e: unknown) {
      setSubmitting(null);
      setError(e instanceof Error ? e.message : "The request expired. Start the connection again.");
    }
  };

  if (!data && !error) {
    return (
      <main className="flex min-h-svh w-full items-center justify-center bg-white px-6 py-12 text-foreground dark:bg-[oklch(0.19_0_0)]">
        <DorkLoader />
      </main>
    );
  }

  if (!data) {
    return (
      <main className="flex min-h-svh w-full items-center justify-center bg-white px-6 py-12 text-foreground dark:bg-[oklch(0.19_0_0)]">
        <div className="flex w-full max-w-[360px] flex-col items-center gap-4 text-center">
          <DorksLogo size={40} />
          <h1 className="text-[20px] leading-7 font-medium tracking-[-0.02em]">Can&apos;t connect this app</h1>
          <p className="text-[13px] leading-5 text-muted-foreground">{error}</p>
        </div>
      </main>
    );
  }

  const options = data.orgs.map((o) => ({ value: o.id, label: o.personal ? `${o.name} (Personal)` : o.name }));
  const currentOrg = data.orgs.find((o) => o.id === orgId) ?? data.orgs[0];

  return (
    <main className="flex min-h-svh w-full items-center justify-center bg-white px-6 py-12 text-foreground dark:bg-[oklch(0.19_0_0)]">
      <div className="flex w-full max-w-[380px] flex-col gap-7 pb-10">
        <header className="flex flex-col items-center gap-4 text-center">
          <DorksLogo size={40} />
          <div className="flex flex-col gap-1">
            <h1 className="text-[20px] leading-7 font-medium tracking-[-0.02em]">{data.clientName} access request</h1>
            <p className="text-[13px] leading-5 text-muted-foreground">{data.clientName} is requesting access to your Dorks workspace</p>
          </div>
        </header>

        <div className="flex flex-col gap-5">
          <section className="flex flex-col gap-2">
            <span className="px-1 text-[12px] leading-4 text-muted-foreground">{data.orgs.length > 1 ? "Select workspace" : "Workspace"}</span>
            <div className={ISLAND}>
              <div className="flex min-h-11 items-center justify-between gap-3 px-3.5 py-2">
                <span className="text-[13px] text-foreground">Workspace</span>
                {data.orgs.length > 1 ? (
                  <Select items={options} value={orgId} disabled={!!submitting} onValueChange={(next) => next && setOrgId(next)}>
                    <SelectTrigger
                      size="sm"
                      aria-label="Select workspace"
                      className="h-7 w-auto gap-1.5 rounded-[7px] border-0 bg-transparent pr-1.5 pl-2.5 text-[13px] font-normal text-foreground transition-colors duration-150 hover:bg-black/[0.065] data-[popup-open]:bg-black/[0.065] dark:bg-transparent dark:hover:bg-white/[0.115] dark:data-[popup-open]:bg-white/[0.115] [&>svg:last-child]:hidden"
                    >
                      <SelectValue />
                      <ChevronsUpDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    </SelectTrigger>
                    <SelectContent align="end" className="min-w-44">
                      {options.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <span className="truncate text-[13px] text-muted-foreground">{currentOrg?.name ?? "Personal"}</span>
                )}
              </div>
              <div className="flex min-h-11 items-center justify-between gap-3 px-3.5 py-2">
                <span className="shrink-0 text-[13px] text-foreground">Account</span>
                <span className="truncate text-[13px] text-muted-foreground">{data.userEmail}</span>
              </div>
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <span className="px-1 text-[12px] leading-4 text-muted-foreground">Workspace scopes</span>
            <div className={ISLAND}>
              <ul className="flex flex-col gap-2.5 px-3.5 py-3">
                {SCOPES.map(({ icon: Icon, label }) => (
                  <li key={label} className="flex items-center gap-2.5 text-[13px] leading-5 text-foreground">
                    <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span>{label}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>

        {error ? (
          <p role="alert" className="text-center text-[13px] leading-5 text-[#dc2626] dark:text-[#f87171]">
            {error}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-2.5 [--control-radius:var(--radius-pill)]">
          <Button type="button" variant="outline" size="default" className="h-10 w-full" disabled={!!submitting} onClick={() => void decide("deny")}>
            Cancel
          </Button>
          <Button type="button" variant="ink" size="default" className="h-10 w-full" disabled={!!submitting} onClick={() => void decide("approve")}>
            {submitting === "approve" ? "Connecting…" : "Confirm"}
          </Button>
        </div>
      </div>
    </main>
  );
}
