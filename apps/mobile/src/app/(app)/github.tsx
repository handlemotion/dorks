import type { GithubConnection } from "@dorks/client";
import { useDorksClient, useGithubConnection } from "@dorks/client/react";
import * as WebBrowser from "expo-web-browser";
import Plus from "lucide-react-native/icons/plus";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { Glyph } from "@/components/Glass";
import { Group, Row } from "@/components/Grouped";
import { GithubLogo } from "@/components/Icon";
import { errorText } from "@/lib/format";
import { type as size, useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

/** Better Auth may send a comma list of roles; the strongest counts. */
const isAdmin = (role: string | null | undefined) => !!role && role.split(",").some((r) => r.trim() === "owner" || r.trim() === "admin");

/**
 * The workspace's GitHub, as Settings › Organization › GitHub installations on the desktop: the accounts the Dorks Agents app is
 * installed on (Manage opens GitHub's page for one), Connect or Add account for an owner or admin, and your own GitHub account, which
 * your workers commit and open pull requests as. GitHub's pages open in the in-app browser with no way back into the app (no return
 * address: Dorks Cloud links the install itself and ends on "You can close this page"), so closing it, or coming back to the app,
 * reads the connection again.
 */
export default function GithubScreen() {
  const c = useColors();
  const { actions } = useDorksClient();
  const { org } = useWorkspace();
  const state = useGithubConnection();
  const connection = state?.data;
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => s === "active" && void actions.refreshGithub().catch(() => {}));
    return () => sub.remove();
  }, [actions]);
  const browse = async (key: string, url: () => Promise<string>) => {
    setBusy(key);
    setError(undefined);
    try {
      await WebBrowser.openBrowserAsync(await url());
      await actions.refreshGithub();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };
  /** A row's action, as a text button in the tint (Settings' way): GitHub's page in the in-app browser, a spinner while it is open. */
  const action: Act = (key, label, url) =>
    busy === key ? (
      <ActivityIndicator color={c.muted} />
    ) : (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={10}
        disabled={!!busy}
        onPress={() => void browse(key, url)}
        style={({ pressed }) => [s.action, (pressed || !!busy) && s.dim]}
      >
        <Text style={[s.actionText, { color: c.brand }]}>{label}</Text>
      </Pressable>
    );
  const failed = state?.status === "error" && !connection;
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      {!connection && !failed ? (
        <ActivityIndicator style={s.spinner} color={c.muted} />
      ) : (
        <>
          <AppGroup
            connection={connection}
            admin={isAdmin(org?.role)}
            error={error ?? (failed ? "Could not load GitHub. Check the connection, then open this page again." : undefined)}
            action={action}
          />
          {connection?.memberAccount !== undefined && (
            <Group title="Your GitHub account" bare footer="Your workers commit and open pull requests as you.">
              <Row
                label={connection.memberAccount ? `@${connection.memberAccount}` : "Not authorized"}
                muted={!connection.memberAccount}
                right={action("authorize", connection.memberAccount ? "Reconnect" : "Authorize", () => actions.githubAuthorizeUrl(""))}
              />
            </Group>
          )}
        </>
      )}
    </ScrollView>
  );
}

type Act = (key: string, label: string, url: () => Promise<string>) => ReactNode;

/** The accounts the Dorks Agents app is installed on, and for an owner or admin, installing it on another. */
function AppGroup({ connection, admin, error, action }: { connection: GithubConnection | undefined; admin: boolean; error: string | undefined; action: Act }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const installations = connection?.installations ?? [];
  const more = installations.length > 0;
  return (
    <Group title="Dorks Agents app" footer={error ?? (admin ? "Your workers reach the repositories you pick on GitHub." : "An owner or admin of this workspace connects GitHub.")}>
      {installations.map((i) => (
        <Row
          key={i.id}
          label={i.account}
          detail={i.suspended ? "Suspended on GitHub" : i.accountType === "Organization" ? "Organization" : "Account"}
          lead={<GithubLogo size={18} color={c.text} />}
          right={i.manageUrl ? action(`manage:${i.id}`, "Manage", async () => i.manageUrl!) : undefined}
        />
      ))}
      {!more && connection && <Row label="GitHub" detail={connection.configured ? "Not connected" : "Not set up on this Dorks Cloud server"} lead={<GithubLogo size={18} color={c.muted} />} muted />}
      {admin && connection?.configured && (
        <Row
          label={more ? "Another account" : "Connect GitHub"}
          detail={more ? "Install the app on another account or organization" : "Install the app and pick repositories"}
          lead={<Glyph symbol="plus" icon={Plus} size={18} color={c.text} />}
          right={action("install", more ? "Add" : "Connect", () => actions.githubInstallUrl(""))}
        />
      )}
    </Group>
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, gap: 8 },
  spinner: { paddingVertical: 32 },
  action: { flexShrink: 0, minHeight: 32, justifyContent: "center" },
  actionText: { fontSize: size.ui },
  dim: { opacity: 0.5 },
});
