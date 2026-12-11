import type { VaultField, VaultItemView, VaultKind, VaultScope } from "@dorks/shared";
import { VAULT_KIND_LABEL, VAULT_KINDS, VAULT_TEMPLATES } from "@dorks/shared";
import { useDorksClient, useStoreValue } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/Button";
import { FormField } from "@/components/FormField";
import { Group } from "@/components/Grouped";
import { errorText } from "@/lib/format";
import { type as size, useColors } from "@/lib/theme";

/**
 * Add to the vault, or edit an item, as a sheet over the vault (the desktop's Add and Edit dialogs). Adding picks a kind (Login, Secret,
 * Card, Note), a title, a login's sign-in page and the kind's fields; editing changes the title and replaces only the values typed (an
 * empty one keeps what is there). Values go in once, masked, and are dropped as soon as they are sent: nothing reads them back.
 */
export default function VaultItemSheet() {
  const { id, scope } = useLocalSearchParams<{ id?: string; scope?: string }>();
  const c = useColors();
  const items = useStoreValue(useDorksClient().vault());
  const item = id ? items.data?.find((i) => i.id === id) : undefined;
  if (id && !item)
    return <View style={[s.fill, s.center, { backgroundColor: c.background }]}>{items.data ? <Text style={{ color: c.muted }}>This item is gone</Text> : <ActivityIndicator color={c.muted} />}</View>;
  return <ItemForm item={item} scope={scope === "shared" ? "shared" : "personal"} />;
}

function ItemForm({ item, scope }: { item: VaultItemView | undefined; scope: VaultScope }) {
  const c = useColors();
  const router = useRouter();
  const { actions } = useDorksClient();
  const { bottom } = useSafeAreaInsets();
  const [kind, setKind] = useState<VaultKind>(item?.kind ?? "login");
  const [title, setTitle] = useState(item?.title ?? "");
  const [url, setUrl] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const fields: VaultField[] = item ? item.fields : VAULT_TEMPLATES[kind];
  const ready = !!title.trim() && (!!item || fields.every((f) => f.optional || (values[f.key] ?? "") !== ""));
  const heading = item ? `Edit ${item.title}` : scope === "shared" ? "Add to the team vault" : "Add to my vault";

  const submit = async () => {
    setPending(true);
    setError(undefined);
    // Only the current kind's fields, and only those typed in.
    const filled = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== "" && fields.some((f) => f.key === k)));
    try {
      if (item) await actions.updateVaultItem(item.id, { title: title.trim(), ...(Object.keys(filled).length ? { values: filled } : {}) });
      else await actions.createVaultItem({ scope, kind, title: title.trim(), url: kind === "login" && url.trim() ? url.trim() : null, values: filled });
      setValues({}); // never hold a value longer than it takes to send it
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (router.canGoBack()) router.back();
      else router.replace("/vault");
    } catch (e) {
      setError(errorText(e));
      setPending(false);
    }
  };

  return (
    <ScrollView
      style={[s.fill, { backgroundColor: c.background }]}
      contentContainerStyle={[s.body, { paddingBottom: bottom + 24 }]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <Text accessibilityRole="header" numberOfLines={2} style={[s.heading, { color: c.text }]}>
        {heading}
      </Text>

      {!item && (
        <View accessibilityRole="radiogroup" accessibilityLabel="Kind" style={[s.kinds, { backgroundColor: c.fill }]}>
          {VAULT_KINDS.map((k) => (
            <Pressable
              key={k}
              accessibilityRole="radio"
              accessibilityLabel={VAULT_KIND_LABEL[k]}
              accessibilityState={{ selected: k === kind }}
              onPress={() => {
                void Haptics.selectionAsync();
                setKind(k);
              }}
              style={[s.kind, k === kind && [s.kindOn, { backgroundColor: c.card }]]}
            >
              <Text style={[s.kindText, { color: k === kind ? c.text : c.muted }]}>{VAULT_KIND_LABEL[k]}</Text>
            </Pressable>
          ))}
        </View>
      )}

      <Group bare footer={kind === "login" && !item ? "The sign-in page is where agents use it." : undefined}>
        <Field label="Title">
          <FormField label="Title" initial={item?.title} placeholder={placeholderOf(kind)} autoFocus={!item} onChange={setTitle} />
        </Field>
        {kind === "login" && !item && (
          <Field label="Sign-in page">
            <FormField label="Sign-in page" placeholder="https://dashboard.stripe.com/login" keyboard="url" onChange={setUrl} />
          </Field>
        )}
      </Group>

      <Group bare footer={item ? "Leave a value empty to keep it. Values are never shown again." : "Values are sealed as soon as you add them and never shown again. Agents ask before each use."}>
        {fields.map((f) => (
          <Field key={`${kind}-${f.key}`} label={f.optional ? `${f.label} (optional)` : f.label}>
            <FormField
              label={f.label}
              placeholder={item ? "Unchanged" : f.label}
              secure={f.kind === "secret"}
              keyboard={f.kind === "email" ? "email-address" : "default"}
              onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))}
            />
          </Field>
        ))}
      </Group>

      {error ? <Text style={[s.error, { color: c.danger }]}>{error}</Text> : null}
      <Button label={item ? "Save" : "Add"} isPending={pending} disabled={!ready || pending} onPress={() => void submit()} />
    </ScrollView>
  );
}

const placeholderOf = (kind: VaultKind) => (kind === "login" ? "Stripe dashboard" : kind === "card" ? "Company Visa" : kind === "note" ? "Recovery codes" : "OpenAI API key");

/** A field on the card, its label above it. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  const c = useColors();
  return (
    <View style={s.field}>
      <Text style={[s.label, { color: c.muted }]}>{label}</Text>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center" },
  body: { paddingHorizontal: 16, paddingTop: 28, gap: 8 },
  heading: { fontSize: 20, lineHeight: 26, fontWeight: "500", textAlign: "center", paddingBottom: 12 },
  kinds: { flexDirection: "row", borderRadius: 10, padding: 2, marginBottom: 16 },
  kind: { flex: 1, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  kindOn: { shadowColor: "#000", shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  kindText: { fontSize: size.small, fontWeight: "500" },
  field: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2 },
  label: { fontSize: size.small, lineHeight: 16 },
  error: { fontSize: size.small, lineHeight: 18, paddingHorizontal: 16, paddingBottom: 8 },
});
