import { Host, SecureField, TextField, useNativeState } from "@expo/ui/swift-ui";
import { accessibilityLabel, autocorrectionDisabled, keyboardType, textInputAutocapitalization } from "@expo/ui/swift-ui/modifiers";
import { Platform, StyleSheet, TextInput } from "react-native";
import { type as size, useColors } from "@/lib/theme";

type Keyboard = "default" | "email-address" | "url";

/**
 * A one-line field in a grouped form. On iOS SwiftUI's own TextField, or SecureField for a secret (masked, never autocorrected, kept out
 * of the keyboard's suggestions), as the composer's and search's are: React Native 0.88's TextInput can drop the key typed right after
 * the first one (react/react-native#58904). Elsewhere (the web preview) a TextInput. It starts empty or at `initial` and reports each
 * change; nothing reads its value back.
 */
export function FormField({
  label,
  initial = "",
  placeholder,
  secure,
  keyboard = "default",
  autoFocus,
  onChange,
}: {
  label: string;
  initial?: string;
  placeholder?: string;
  secure?: boolean;
  keyboard?: Keyboard;
  autoFocus?: boolean;
  onChange: (text: string) => void;
}) {
  const c = useColors();
  const state = useNativeState(initial);
  if (Platform.OS === "ios") {
    const modifiers = [autocorrectionDisabled(), textInputAutocapitalization("never"), keyboardType(keyboard), accessibilityLabel(label)];
    return (
      <Host style={s.field}>
        {secure ? (
          <SecureField text={state} placeholder={placeholder ?? label} autoFocus={autoFocus} onTextChange={onChange} modifiers={modifiers} />
        ) : (
          <TextField text={state} placeholder={placeholder ?? label} autoFocus={autoFocus} onTextChange={onChange} modifiers={modifiers} />
        )}
      </Host>
    );
  }
  return (
    <TextInput
      defaultValue={initial}
      placeholder={placeholder ?? label}
      placeholderTextColor={c.subtle}
      secureTextEntry={secure}
      autoFocus={autoFocus}
      autoCorrect={false}
      autoCapitalize="none"
      keyboardType={keyboard}
      accessibilityLabel={label}
      onChangeText={onChange}
      style={[s.field, s.web, { color: c.text }]}
    />
  );
}

const s = StyleSheet.create({
  field: { flex: 1, minWidth: 0, height: 44 },
  web: { fontSize: size.ui, ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}) },
});
