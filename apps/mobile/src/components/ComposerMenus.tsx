import type { AgentModelChoice } from "@dorks/shared";
import { modelLabel } from "@dorks/shared";
import { BottomSheet, Button, HStack, Image, List, Menu, Picker, Section, Spacer, Text as UIText } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
  pickerStyle,
  presentationDragIndicator,
  resizable,
  shapes,
  strokeBorder,
  tag,
} from "@expo/ui/swift-ui/modifiers";
import { useAssets } from "expo-asset";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import { useState, type ReactNode } from "react";
import { HostedIcon } from "@/components/Icon";
import { composerControl, useColors, useIsDark } from "@/lib/theme";

const DEFAULT = "default";

export type Provider = "claude" | "codex" | "antigravity" | "devin";

/** Each agent's mark in the muted grey, as the web composer draws it; Codex's GPT models show OpenAI's. Rendered from packages/ui's logos. */
const MARKS = {
  light: {
    claude: require("../../assets/providers/claude-light.png") as number,
    codex: require("../../assets/providers/codex-light.png") as number,
    openai: require("../../assets/providers/openai-light.png") as number,
    antigravity: require("../../assets/providers/antigravity-light.png") as number,
    devin: require("../../assets/providers/devin-light.png") as number,
  },
  dark: {
    claude: require("../../assets/providers/claude-dark.png") as number,
    codex: require("../../assets/providers/codex-dark.png") as number,
    openai: require("../../assets/providers/openai-dark.png") as number,
    antigravity: require("../../assets/providers/antigravity-dark.png") as number,
    devin: require("../../assets/providers/devin-dark.png") as number,
  },
};

const ALL_MARKS = [...Object.values(MARKS.light), ...Object.values(MARKS.dark)];

export function ProviderMark({ provider, model }: { provider: Provider; model?: string }) {
  const tone = useIsDark() ? "dark" : "light";
  // useAssets loads its modules once, so load every mark and pick one.
  const [assets] = useAssets(ALL_MARKS);
  const uri = assets?.[ALL_MARKS.indexOf(MARKS[tone][provider === "codex" && model ? "openai" : provider])]?.localUri;
  if (!uri) return null;
  return <Image uiImage={uri} modifiers={[resizable(), frame({ width: 14, height: 14 })]} />;
}
const thinkingLabel = (effort: string) => (effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1));

export function ModelMenu({
  choices,
  model,
  effort,
  onChange,
  agent,
  provider,
  agentPicker,
}: {
  choices: AgentModelChoice[];
  model: string | undefined;
  effort: string | undefined;
  onChange: (model: string | null, effort: string | null) => void;
  agent: string;
  provider: Provider;
  agentPicker: ReactNode;
}) {
  const c = useColors();
  const [presented, setPresented] = useState(false);
  const selected = choices.find((m) => m.model === (model ?? DEFAULT));
  const label = selected ? modelLabel(selected).replace(/^Claude /, "") : agent;
  const efforts = selected?.efforts ?? [];
  const thinking = efforts.length > 0 ? thinkingLabel(effort ?? DEFAULT) : undefined;
  return (
    <BottomSheet
      isPresented={presented}
      onIsPresentedChange={setPresented}
      anchor={
        <Button onPress={() => setPresented(true)} modifiers={[buttonStyle("plain"), accessibilityLabel(`Model: ${label}${thinking ? `, thinking: ${thinking}` : ""}`)]}>
          <HStack
            spacing={6}
            modifiers={[
              padding({ horizontal: 9 }),
              frame({ maxWidth: 140 }),
              frame({ height: composerControl.height }),
              strokeBorder({ shape: "capsule", content: c.border }),
              frame({ height: composerControl.target }),
              contentShape(shapes.rectangle()),
            ]}
          >
            <ProviderMark provider={provider} model={model} />
            <UIText modifiers={[font({ size: 13, weight: "medium" }), foregroundStyle(c.text), lineLimit(1)]}>{label}</UIText>
            {thinking && <UIText modifiers={[font({ size: 12 }), foregroundStyle(c.muted), lineLimit(1)]}>{thinking}</UIText>}
            <HostedIcon icon={ChevronDown} size={12} color={c.muted} />
          </HStack>
        </Button>
      }
    >
      <List modifiers={[presentationDragIndicator("visible")]}>
        <HStack>
          <UIText modifiers={[font({ size: 17, weight: "medium" })]}>Model and thinking</UIText>
          <Spacer />
          <Button label="Done" onPress={() => setPresented(false)} />
        </HStack>
        {agentPicker}
        {choices.length > 0 && (
          <Section title="Model">
            <Picker modifiers={[pickerStyle("inline")]} selection={model ?? DEFAULT} onSelectionChange={(m: string) => onChange(m === DEFAULT ? null : m, null)}>
              <UIText modifiers={[tag(DEFAULT)]}>Default</UIText>
              {choices
                .filter((m) => m.model !== DEFAULT)
                .map((m) => (
                  <UIText key={m.model} modifiers={[tag(m.model)]}>
                    {modelLabel(m)}
                  </UIText>
                ))}
            </Picker>
          </Section>
        )}
        {thinking && (
          <Section title="Thinking">
            <Picker modifiers={[pickerStyle("inline")]} selection={effort ?? DEFAULT} onSelectionChange={(e: string) => onChange(model ?? null, e === DEFAULT ? null : e)}>
              <UIText modifiers={[tag(DEFAULT)]}>Default</UIText>
              {efforts.map((e) => (
                <UIText key={e} modifiers={[tag(e)]}>
                  {thinkingLabel(e)}
                </UIText>
              ))}
            </Picker>
          </Section>
        )}
      </List>
    </BottomSheet>
  );
}

/** `""` is no repository: a nerd (mode `nerd`). */
export function RepoMenu({ repos, value, onChange }: { repos: string[]; value: string; onChange: (repo: string) => void }) {
  return (
    <Menu label="Repository">
      <Picker selection={value} onSelectionChange={(r: string) => onChange(r)}>
        <UIText modifiers={[tag("")]}>None (a nerd)</UIText>
        {repos.map((r) => (
          <UIText key={r} modifiers={[tag(r)]}>
            {r}
          </UIText>
        ))}
      </Picker>
    </Menu>
  );
}

/** `""` is the base machine. Only builds with an image can start a session. */
export function BuildMenu({ builds, value, onChange }: { builds: { id: string; name: string }[]; value: string; onChange: (id: string) => void }) {
  if (!builds.length) return null;
  return (
    <Menu label="Build">
      <Picker selection={value} onSelectionChange={(id: string) => onChange(id)}>
        <UIText modifiers={[tag("")]}>Base machine</UIText>
        {builds.map((b) => (
          <UIText key={b.id} modifiers={[tag(b.id)]}>
            {b.name}
          </UIText>
        ))}
      </Picker>
    </Menu>
  );
}
