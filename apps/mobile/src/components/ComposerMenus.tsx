import { BottomSheet, Button, HStack, Host, Image, List, Menu, Picker, Section, Spacer, Text as UIText } from "@expo/ui/swift-ui";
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
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useAssets } from "expo-asset";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import { useState } from "react";
import { HostedIcon } from "@/components/Icon";
import { repoName, type Environment, type EnvironmentBuild } from "@/lib/environment";
import { AGENT_NAMES, optionKey, type Agent, type ModelOption } from "@/lib/models";
import { composerControl, useColors, useIsDark } from "@/lib/theme";

/** The base machine's list stops here. */
const MAX_BASE_REPOS = 40;

export type Provider = Agent;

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

/**
 * The model chip and its sheet: every agent's models in one list (the agent follows from the model), then the thinking level of the
 * chosen one. A model's own name carries its version; Claude's prefix is dropped on the chip.
 */
export function ModelMenu({
  options,
  option,
  effort,
  onChange,
}: {
  options: ModelOption[];
  option: ModelOption | undefined;
  effort: string | undefined;
  onChange: (option: ModelOption, effort: string | undefined) => void;
}) {
  const c = useColors();
  const [presented, setPresented] = useState(false);
  const label = option ? option.name.replace(/^Claude /, "") : "Model";
  const thinking = option?.efforts.length ? thinkingLabel(effort ?? option.efforts[0]!) : undefined;
  const agents = [...new Set(options.map((o) => o.provider))];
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
              frame({ maxWidth: 160 }),
              frame({ height: composerControl.height }),
              strokeBorder({ shape: "capsule", content: c.border }),
              frame({ height: composerControl.target }),
              contentShape(shapes.rectangle()),
            ]}
          >
            {option && <ProviderMark provider={option.provider} model={option.model || undefined} />}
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
        {agents.map((a) => (
          <Section key={a} title={AGENT_NAMES[a]}>
            {options
              .filter((o) => o.provider === a)
              .map((o) => (
                <Button key={optionKey(o)} onPress={() => onChange(o, undefined)} modifiers={[buttonStyle("plain")]}>
                  <HStack spacing={10}>
                    <UIText modifiers={[foregroundStyle(c.text)]}>{o.name}</UIText>
                    <Spacer />
                    {option && optionKey(o) === optionKey(option) && <HostedIcon icon={Check} size={16} color={c.text} />}
                  </HStack>
                </Button>
              ))}
          </Section>
        ))}
        {option && thinking && (
          <Section title="Thinking">
            <Picker modifiers={[pickerStyle("inline")]} selection={effort ?? option.efforts[0]} onSelectionChange={(e: string) => onChange(option, e)}>
              {option.efforts.map((e) => (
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

/**
 * Where a new chat starts, one native menu: every build lists its repositories and picking one picks both; the repositories no build
 * holds start on the base machine. `""` is no repository: a nerd, on the default build.
 */
export function EnvironmentMenu({ builds, repositories, value, onChange }: { builds: EnvironmentBuild[]; repositories: string[]; value: Environment; onChange: (env: Environment) => void }) {
  const c = useColors();
  const build = builds.find((b) => b.id === value.buildId);
  const inBuild = new Set(builds.flatMap((b) => b.repos.map((r) => r.toLowerCase())));
  const base = [...new Set([value.buildId === null && value.repo ? value.repo : "", ...repositories])].filter((r) => r && !inBuild.has(r.toLowerCase())).slice(0, MAX_BASE_REPOS);
  const label = [build?.name, value.repo && repoName(value.repo)].filter(Boolean).join(" · ") || "No repository";
  const check = (on: boolean) => (on ? "checkmark" : undefined);
  const same = (r: string) => r.toLowerCase() === value.repo.toLowerCase();
  return (
    <Host matchContents>
      <Menu label={label} systemImage={build ? "shippingbox" : "folder"} modifiers={[buttonStyle("bordered"), tint(c.text), accessibilityLabel(`Environment: ${label}`)]}>
        {builds.map((b) => (
          <Section key={b.id} title={b.name}>
            {b.repos.map((r) => (
              <Button key={r} label={r} systemImage={check(b.id === value.buildId && same(r))} onPress={() => onChange({ buildId: b.id, repo: r })} />
            ))}
          </Section>
        ))}
        <Section title={builds.length ? "Base machine" : undefined}>
          {base.map((r) => (
            <Button key={r} label={r} systemImage={check(value.buildId === null && same(r))} onPress={() => onChange({ buildId: null, repo: r })} />
          ))}
          <Button label="No repository" systemImage={check(!value.repo)} onPress={() => onChange({ buildId: null, repo: "" })} />
        </Section>
      </Menu>
    </Host>
  );
}
