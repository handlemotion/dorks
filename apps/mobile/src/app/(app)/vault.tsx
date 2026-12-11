import type { VaultItemView, VaultKind, VaultScope } from "@dorks/shared";
import { VAULT_KIND_LABEL } from "@dorks/shared";
import { useDorksClient, useStoreValue } from "@dorks/client/react";
import { Button, Host, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";
import type { SFSymbol } from "expo-symbols";
import { useRouter } from "expo-router";
import CreditCard from "lucide-react-native/icons/credit-card";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import KeyRound from "lucide-react-native/icons/key-round";
import Plus from "lucide-react-native/icons/plus";
import StickyNote from "lucide-react-native/icons/sticky-note";
import User from "lucide-react-native/icons/user";
import { useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet } from "react-native";
import { Glyph } from "@/components/Glass";
import { Group, Row } from "@/components/Grouped";
import { HostedIcon, type LucideIcon } from "@/components/Icon";
import { ago, errorText } from "@/lib/format";
import { useColors } from "@/lib/theme";

const KIND_ORDER: Record<VaultKind, number> = { login: 0, secret: 1, card: 2, note: 3 };
export const VAULT_GLYPH: Record<VaultKind, { symbol: SFSymbol; icon: LucideIcon }> = {
  login: { symbol: "person.crop.circle", icon: User },
  secret: { symbol: "key", icon: KeyRound },
  card: { symbol: "creditcard", icon: CreditCard },
  note: { symbol: "note.text", icon: StickyNote },
};

const hostOf = (url: string | null) => {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

/**
 * The vault (docs/vault.md), as Settings › Vault on the desktop: the logins, keys, cards and notes agents may ask to use, yours alone
 * and the team's. Each item shows its kind, the name agents refer to it by, its site and when it was last used; never a value. Add
 * and Edit open a sheet (vault-item); Delete asks first.
 */
export default function VaultScreen() {
  const c = useColors();
  const client = useDorksClient();
  const items = useStoreValue(client.vault());
  const router = useRouter();
  const [error, setError] = useState<string>();
  const shown = [...(items.data ?? [])].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.title.localeCompare(b.title));
  const loading = items.data === undefined && items.status !== "error";
  const add = (scope: VaultScope) => router.push({ pathname: "/vault-item", params: { scope } });
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      {loading ? (
        <ActivityIndicator style={s.spinner} color={c.muted} />
      ) : (
        (["personal", "shared"] as const).map((scope) => (
          <Group
            key={scope}
            title={scope === "personal" ? "My vault" : "Team vault"}
            footer={
              items.status === "error" && !items.data
                ? "Could not load the vault. Check the connection, then open this page again."
                : scope === "personal"
                  ? "Only you see these, and only you can let an agent use one."
                  : "Everyone on the team sees these and can let their agents use one."
            }
          >
            {shown
              .filter((i) => i.scope === scope)
              .map((i) => (
                <ItemRow key={i.id} item={i} onError={setError} />
              ))}
            <Row label={scope === "personal" ? "Add to my vault" : "Add to the team vault"} lead={<Glyph symbol="plus" icon={Plus} size={18} color={c.brand} />} onPress={() => add(scope)} />
          </Group>
        ))
      )}
      {error ? <Group footer={error}>{null}</Group> : null}
    </ScrollView>
  );
}

function ItemRow({ item, onError }: { item: VaultItemView; onError: (e?: string) => void }) {
  const c = useColors();
  const router = useRouter();
  const { actions } = useDorksClient();
  const [busy, setBusy] = useState(false);
  const host = hostOf(item.url);
  const glyph = VAULT_GLYPH[item.kind];
  const remove = () =>
    Alert.alert(`Delete ${item.title}?`, "Agents can no longer use it.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          setBusy(true);
          actions.deleteVaultItem(item.id).then(
            () => onError(undefined),
            (e: unknown) => (onError(errorText(e)), setBusy(false)),
          );
        },
      },
    ]);
  return (
    <Row
      label={item.title}
      detail={[VAULT_KIND_LABEL[item.kind], item.name, host, item.lastUsedAt ? `used ${ago(item.lastUsedAt)}` : "never used"].filter(Boolean).join(" · ")}
      lead={<Glyph symbol={glyph.symbol} icon={glyph.icon} size={18} color={c.text} />}
      right={
        busy ? (
          <ActivityIndicator color={c.muted} />
        ) : item.canEdit ? (
          <Host matchContents>
            <Menu label={<HostedIcon icon={Ellipsis} size={18} color={c.muted} box={32} />} modifiers={[accessibilityLabel(`${item.title} actions`)]}>
              <Button label="Edit" systemImage="pencil" onPress={() => router.push({ pathname: "/vault-item", params: { id: item.id } })} />
              <Button label="Delete" systemImage="trash" role="destructive" onPress={remove} />
            </Menu>
          </Host>
        ) : undefined
      }
    />
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, gap: 8 },
  spinner: { paddingVertical: 32 },
});
