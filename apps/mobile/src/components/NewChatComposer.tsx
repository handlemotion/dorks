import type { Settings } from "@dorks/client";
import { useBuilds, useConnection, useDorks, useDorksClient, useGithubRepos, useSettingsState } from "@dorks/client/react";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Composer } from "@/components/Composer";
import { EnvironmentMenu, ModelMenu } from "@/components/ComposerMenus";
import { WorkspaceSetup } from "@/components/WorkspaceSetup";
import { environmentOf, initialEnvironment, type Environment, type EnvironmentBuild } from "@/lib/environment";
import { firstAgent, newChatModels, resolvePick, startingEffort, type ModelPick } from "@/lib/models";
import { type as size, useColors } from "@/lib/theme";

/** Where a new chat starts: a group's + on the home page picks its repository or build. */
export type NewChatPreset = { repo?: string; buildId?: string; at: number };

/** The model last picked for a new chat, kept for the next one while the app runs. */
let lastPick: ModelPick | undefined;

/** The repositories chats used, then everything the GitHub login can see. */
function useRepositories() {
  const github = useGithubRepos();
  const dorks = useDorks();
  const recent = [...new Set(dorks?.map((d) => d.repo).filter(Boolean) ?? [])].sort();
  return [...new Set([...recent, ...(github?.repos ?? [])])];
}

/** Where a group's + starts: the repository in the build that holds it (or the build named), else the base machine. */
function presetEnvironment(builds: EnvironmentBuild[], preset: NewChatPreset): Environment | undefined {
  const build = builds.find((b) => b.id === preset.buildId);
  if (preset.repo) return build ? environmentOf([build], preset.repo) : environmentOf(builds, preset.repo);
  return build ? { buildId: build.id, repo: build.repos[0]! } : undefined;
}

/** Where the new chat starts (a build with its repository, or a repository on the base machine) and the model it runs. */
function useNewChatOptions(settings?: Settings, preset?: NewChatPreset) {
  const dorks = useDorks();
  const repositories = useRepositories();
  // A chat starts in a repository, so only built builds that hold one are offered.
  const builds: EnvironmentBuild[] = (useBuilds() ?? []).filter((b) => b.image && b.repos.length > 0).map((b) => ({ id: b.id, name: b.name, repos: b.repos.map((r) => r.repo) }));
  const [picked, setPicked] = useState<Environment>();
  useEffect(() => {
    if (preset) setPicked(presetEnvironment(builds, preset));
    // Only a new preset resets the choice, not the lists loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset]);
  // A picked build that is gone falls back like an unpicked one.
  const env = picked && (picked.buildId === null || builds.some((b) => b.id === picked.buildId)) ? picked : initialEnvironment(builds, repositories, settings?.defaultBuildId, dorks ?? []);
  const options = newChatModels(settings, true);
  const [pick, setPick] = useState(lastPick);
  const model = resolvePick(options, pick, firstAgent(settings));
  const modelMenu = (
    <ModelMenu
      options={options}
      option={model?.option}
      effort={model?.effort}
      onChange={(option, effort) => {
        lastPick = { provider: option.provider, model: option.model, effort: effort ?? startingEffort(option) };
        setPick(lastPick);
      }}
    />
  );
  const environmentMenu = <EnvironmentMenu builds={builds} repositories={repositories} value={env} onChange={setPicked} />;
  return { env, model, modelMenu, environmentMenu };
}

/**
 * The home page's composer: sending starts a session with the chosen agent, repository and build, then opens it. While the workspace
 * still needs setting up, its checklist sits above.
 */
export function NewChatComposer({ preset }: { preset?: NewChatPreset }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const router = useRouter();
  const { data: settings, error: settingsError } = useSettingsState();
  const { live } = useConnection();
  const { env, model, modelMenu, environmentMenu } = useNewChatOptions(settings, preset);
  const error = settingsError?.message ?? (live === "offline" ? "Reconnecting to the workspace…" : undefined);

  const start = async (message: string) => {
    const { id } = await actions.createDork({
      message,
      provider: model?.option.provider ?? "claude",
      location: "cloud",
      // A nerd has no repository, so no build applies: it starts on the default build, as the server falls back.
      ...(env.repo ? { repo: env.repo, mode: "code" as const, buildId: env.buildId } : { mode: "nerd" as const }),
      model: model?.option.model || undefined,
      effort: model?.effort,
    });
    router.push({ pathname: "/chat/[id]", params: { id } });
  };

  return (
    <Composer
      busy={false}
      onSend={start}
      modelMenu={modelMenu}
      placeholder="New chat"
      focusKey={preset?.at}
      above={
        <>
          <View style={s.chips}>{environmentMenu}</View>
          {error && (
            <Text accessibilityRole="alert" style={[s.error, { color: c.danger }]}>
              {error}
            </Text>
          )}
          {settings && <WorkspaceSetup settings={settings} />}
        </>
      }
    />
  );
}

const s = StyleSheet.create({
  chips: { flexDirection: "row", paddingHorizontal: 2 },
  error: { fontSize: size.small, paddingHorizontal: 10 },
});
