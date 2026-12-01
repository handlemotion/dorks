import { useBuild, useDorksClient } from "@dorks/client/react";
import { MAX_QUESTION_ANSWER, questionReply, RUN_STEPS, type Block, type ChatRun, type DraftView, type ProgressTask } from "@dorks/shared";
import { useRouter } from "expo-router";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { useRef, useState, type ReactNode } from "react";
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "@/components/Button";
import { errorText } from "@/lib/format";
import { radius, type as size, useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

type CardBlock<K extends Block["kind"]> = Extract<Block, { kind: K }>;
type StepState = "pending" | "running" | "passed" | "failed" | "skipped";
const STEP_ICON: Record<StepState, SFSymbol> = {
  pending: "circle",
  running: "circle.dotted",
  passed: "checkmark.circle",
  failed: "xmark.circle",
  skipped: "minus.circle",
};

function Card({ icon, title, children }: { icon: SFSymbol; title: string; children?: ReactNode }) {
  const c = useColors();
  return (
    <View style={[s.card, { backgroundColor: c.card }]}>
      <View style={s.row}>
        <SymbolView name={icon} size={16} tintColor={c.muted} />
        <Text accessibilityRole="header" style={[s.title, { color: c.text }]}>
          {title}
        </Text>
      </View>
      {children}
    </View>
  );
}

function Detail({ children, error, mono }: { children: ReactNode; error?: boolean; mono?: boolean }) {
  const c = useColors();
  return (
    <Text selectable style={[s.detail, mono && s.mono, { color: error ? c.danger : c.muted }]}>
      {children}
    </Text>
  );
}

function safeUrl(value?: string | null) {
  return value?.startsWith("https://") ? value : undefined;
}

function Step({ label, state, detail, url }: { label: string; state: StepState; detail?: string; url?: string }) {
  const c = useColors();
  const link = safeUrl(url);
  const color = state === "failed" ? c.danger : state === "passed" ? c.open : c.muted;
  const content = (
    <View style={s.row}>
      <SymbolView name={STEP_ICON[state]} size={14} tintColor={color} />
      <View style={s.step}>
        <Text style={{ color: c.text, textDecorationLine: link ? "underline" : undefined }}>{label}</Text>
        {!!detail && <Detail>{detail}</Detail>}
      </View>
    </View>
  );
  return link ? (
    <Pressable accessibilityRole="link" accessibilityLabel={`${label}, ${state}`} onPress={() => void Linking.openURL(link).catch(() => {})}>
      {content}
    </Pressable>
  ) : (
    <View accessibilityLabel={`${label}, ${state}`}>{content}</View>
  );
}

function CardAction({ label, action, pending, disabled, secondary }: { label: string; action: () => void; pending?: boolean; disabled?: boolean; secondary?: boolean }) {
  return <Button label={label} size="sm" intent={secondary ? "outline" : "primary"} style={s.button} onPress={action} disabled={disabled} isPending={pending} />;
}

function LinkAction({ label, url }: { label: string; url?: string | null }) {
  const link = safeUrl(url);
  return link ? <CardAction label={label} secondary action={() => void Linking.openURL(link).catch(() => {})} /> : null;
}

function useDecision() {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (action: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError(undefined);
    try {
      await action();
      setAnswered(true);
    } catch (e) {
      setError(errorText(e));
      lock.current = false;
    } finally {
      setPending(false);
    }
  };
  return { run, pending, answered, error };
}

export function TodoCard({ tasks }: { tasks: ProgressTask[] }) {
  const c = useColors();
  if (!tasks.length) return null;
  return (
    <Card icon="checklist" title={`To-dos ${tasks.filter((t) => t.status === "completed").length}/${tasks.length}`}>
      {tasks.map((t, i) => (
        <View key={i} style={s.row}>
          <SymbolView name={STEP_ICON[t.status === "completed" ? "passed" : t.status === "in_progress" ? "running" : "pending"]} size={14} tintColor={t.status === "completed" ? c.open : c.muted} />
          <Text style={[s.step, { color: t.status === "completed" ? c.muted : c.text, textDecorationLine: t.status === "completed" ? "line-through" : undefined }]}>{t.content}</Text>
        </View>
      ))}
    </Card>
  );
}

export function PreviewCard({ preview }: { preview?: { port: number; url: string; title?: string } }) {
  if (!preview) return null;
  return (
    <Card icon="safari" title={preview.title || `Preview on port ${preview.port}`}>
      <View style={s.actions}>
        <LinkAction label="Open preview" url={preview.url} />
      </View>
    </Card>
  );
}

const BUILD_STEP_LABELS: Record<(typeof RUN_STEPS)[number], string> = {
  prepare: "Prepare machine",
  create: "Create sandbox",
  start: "Start sandbox",
  clone: "Clone repositories",
  setup: "Run setup",
  scan: "Check services",
  save: "Save image",
  finish: "Finish",
};
const BUILD_STATUS = { queued: "Queued", running: "Building", succeeded: "Image ready", failed: "Build failed", cancelled: "Build cancelled" };

function buildStepState(run: ChatRun, index: number): StepState {
  const current = run.step ? RUN_STEPS.indexOf(run.step) : -1;
  if (run.status === "succeeded" || (current >= 0 && index < current)) return "passed";
  if (current !== index) return "pending";
  if (run.status === "failed") return "failed";
  if (run.status === "running") return "running";
  return run.status === "cancelled" ? "skipped" : "pending";
}

export function BuildRunCard({ run }: { run: ChatRun }) {
  return (
    <Card icon="hammer" title={run.buildName}>
      <Detail error={run.status === "failed"}>{BUILD_STATUS[run.status]}</Detail>
      {RUN_STEPS.map((step, i) => (
        <Step key={step} label={BUILD_STEP_LABELS[step]} state={buildStepState(run, i)} />
      ))}
      {!!run.error && <Detail error>{run.error}</Detail>}
    </Card>
  );
}

export function BuildDraftCard({ block }: { block: CardBlock<"build"> }) {
  if (block.approved && block.run) return <BuildRunCard run={block.run} />;
  const waiting = block.approved === null && !block.withdrawn;
  const status = block.withdrawn ? "Withdrawn" : block.approved === true ? "Approved" : block.approved === false ? "Rejected" : "Waiting for review";
  const diff = block.changes?.script;
  return (
    <Card icon="shippingbox" title={`Machine change · ${block.buildName}`}>
      <Detail>{status}</Detail>
      {!!block.note && <Detail>{block.note}</Detail>}
      {!!block.reason && <Detail>{block.reason}</Detail>}
      {waiting && block.buildId ? <BuildDecision buildId={block.buildId} draftId={block.draftId} /> : diff && <Detail mono>{diff.lines.map((line) => `${line.kind} ${line.text}`).join("\n")}</Detail>}
    </Card>
  );
}

function BuildDecision({ buildId, draftId }: { buildId: string; draftId: string }) {
  const { actions } = useDorksClient();
  const { org } = useWorkspace();
  const build = useBuild(buildId);
  const draft = build?.drafts.find((d) => d.id === draftId && d.status === "submitted");
  const [reviewed, setReviewed] = useState<number>();
  const [missing, setMissing] = useState<string[]>([]);
  const { run, pending, answered, error } = useDecision();
  const manager = org?.role?.split(",").some((r) => ["owner", "admin"].includes(r.trim()));
  return (
    <>
      {draft && reviewed === draft.updatedAt && <DraftDetails draft={draft} oldScript={build?.setupScript} />}
      {draft && reviewed !== draft.updatedAt && (
        <View style={s.actions}>
          <CardAction label="Review" secondary action={() => setReviewed(draft.updatedAt)} />
        </View>
      )}
      {manager && draft && reviewed === draft.updatedAt && !answered && (
        <View style={s.actions}>
          <CardAction label="Reject" secondary disabled={pending} action={() => void run(() => actions.rejectDraft(buildId, draftId))} />
          <CardAction
            label="Approve"
            pending={pending}
            action={() =>
              void run(async () => {
                const result = await actions.approveDraft(buildId, draftId, reviewed);
                setMissing(result.missing);
              })
            }
          />
        </View>
      )}
      {!!missing.length && <Detail>Variables required · {missing.join(", ")}</Detail>}
      {!!error && <Detail error>{error}</Detail>}
    </>
  );
}

function DraftDetails({ draft, oldScript }: { draft: DraftView; oldScript?: string }) {
  return (
    <>
      <Detail>{draft.spec.machineType}</Detail>
      {!!draft.spec.repos.length && <Detail>{draft.spec.repos.join(", ")}</Detail>}
      {!!draft.spec.services.length && <Detail>Services · {draft.spec.services.map((service) => service.name).join(", ")}</Detail>}
      {!!draft.vars.length && <Detail>Variables · {draft.vars.map((v) => v.name).join(", ")}</Detail>}
      {draft.previewEnv !== undefined && <Detail>Verification · {draft.previewEnv ? "Configured" : "Removed"}</Detail>}
      {draft.spec.setupScript !== oldScript && <Detail mono>{draft.spec.setupScript || "Remove setup script"}</Detail>}
    </>
  );
}

export function VerificationCard({ run }: { run: CardBlock<"verificationRun">["run"] }) {
  const status =
    run.status === "running"
      ? "Verifying"
      : run.status === "failed"
        ? "Could not verify"
        : run.verdict === "success"
          ? "Verified, no regressions"
          : run.verdict === "failure"
            ? "Found a regression"
            : "Inconclusive";
  return (
    <Card icon="checkmark.shield" title={status}>
      <Detail mono>
        {run.baseSha.slice(0, 7)} → {run.draft ? "uncommitted" : run.headSha.slice(0, 7)}
      </Detail>
      {run.steps.map((step, i) => (
        <Step key={i} label={step.label} state={step.state} detail={[step.detail, ...(step.issues ?? [])].filter(Boolean).join("\n")} />
      ))}
      {!!run.title && <Detail>{run.title}</Detail>}
      {!!run.error && <Detail error>{run.error}</Detail>}
      {run.checkUrl && (
        <View style={s.actions}>
          <LinkAction label="View check" url={run.checkUrl} />
        </View>
      )}
    </Card>
  );
}

const SHIP_STATUS = { watching: "Shipping", shipped: "Shipped", failed: "Ship failed", stalled: "Ship stalled", quiet: "No deployment activity" };

export function ShipCard({ ship, dorkId }: { ship: CardBlock<"ship">["ship"]; dorkId: string }) {
  const router = useRouter();
  return (
    <Card icon="paperplane" title={`${SHIP_STATUS[ship.status]} · #${ship.number}`}>
      {!!ship.title && <Detail>{ship.title}</Detail>}
      {ship.stages.map((stage) => (
        <Step key={stage.id} label={stage.name} state={stage.state} url={stage.url ?? stage.environmentUrl} detail={stage.detail} />
      ))}
      <View style={s.actions}>
        <CardAction label="View pull request" secondary action={() => router.push({ pathname: "/pr", params: { dork: dorkId, url: ship.url } })} />
      </View>
    </Card>
  );
}

export function MergeRequestCard({ block, dorkId }: { block: CardBlock<"merge">; dorkId: string }) {
  const router = useRouter();
  return (
    <Card icon="arrow.triangle.merge" title={`Pull request #${block.number} · ${block.status === "pending" ? "Merge requested" : block.status}`}>
      <Detail>{block.title}</Detail>
      {!!block.note && <Detail>{block.note}</Detail>}
      {!!block.reason && <Detail error={block.status === "failed"}>{block.reason}</Detail>}
      <View style={s.actions}>
        <CardAction
          label="Review pull request"
          secondary
          action={() => router.push({ pathname: "/pr", params: { dork: dorkId, url: block.url, sha: block.status === "pending" ? block.sha : undefined } })}
        />
      </View>
    </Card>
  );
}

export function InputRequestCard({ block, dorkId }: { block: CardBlock<"input">; dorkId: string }) {
  const { target } = useWorkspace();
  return (
    <Card icon="key" title={block.title}>
      {!!block.description && <Detail>{block.description}</Detail>}
      {block.status === "pending" && target?.kind === "cloud" ? (
        <InputForm block={block} dorkId={dorkId} />
      ) : (
        <Detail>{block.status === "pending" ? "Waiting for an answer in Dorks on your Mac" : block.status}</Detail>
      )}
    </Card>
  );
}

export function QuestionCard({ block, dork }: { block: CardBlock<"question">; dork: { id: string; archived?: boolean } }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const { run, pending, answered, error } = useDecision();
  const [values, setValues] = useState<Record<number, string>>({});
  const [custom, setCustom] = useState<Record<number, boolean>>({});
  const setAnswer = (i: number, value: string) => setValues((previous) => ({ ...previous, [i]: value }));
  const disabled = pending || dork.archived;
  const replies = block.questions.map((_, i) => values[i]?.trim() || undefined);
  const submit = () => void run(() => actions.sendMessage(dork.id, questionReply(block.id, block.questions, replies)));
  return (
    <Card icon="bubble.left" title="Questions">
      {block.status !== "pending" || answered ? (
        <Detail>{block.status === "skipped" ? "Questions skipped" : "Reply sent"}</Detail>
      ) : (
        <>
          {block.questions.map((question, i) => (
            <View key={i} style={s.field}>
              <Text accessibilityRole="header" style={[s.title, { color: c.text }]}>
                {question.question}
              </Text>
              {question.options?.map((option) => {
                const selected = !custom[i] && values[i] === option.label;
                return (
                  <Pressable
                    key={option.label}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled }}
                    disabled={disabled}
                    onPress={() => {
                      setCustom((previous) => ({ ...previous, [i]: false }));
                      setAnswer(i, selected ? "" : option.label);
                    }}
                    style={[s.input, { backgroundColor: selected ? c.fill : c.background }]}
                  >
                    <Text style={{ color: c.text }}>{option.label}</Text>
                    {option.description && <Detail>{option.description}</Detail>}
                  </Pressable>
                );
              })}
              {question.options && !custom[i] ? (
                <View style={s.actions}>
                  <CardAction
                    label="Write an answer"
                    secondary
                    disabled={disabled}
                    action={() => {
                      setCustom((previous) => ({ ...previous, [i]: true }));
                      setAnswer(i, "");
                    }}
                  />
                </View>
              ) : (
                <TextInput
                  accessibilityLabel={`Answer to ${question.question}`}
                  editable={!disabled}
                  multiline
                  maxLength={MAX_QUESTION_ANSWER}
                  placeholder="Write an answer"
                  placeholderTextColor={c.muted}
                  value={values[i] ?? ""}
                  onChangeText={(text) => setAnswer(i, text)}
                  style={[s.input, { color: c.text, backgroundColor: c.background }]}
                />
              )}
            </View>
          ))}
          {!dork.archived && (
            <View style={s.actions}>
              <CardAction label={replies.some(Boolean) ? "Send answers" : "Skip"} pending={pending} action={submit} />
            </View>
          )}
          {error && <Detail error>{error}</Detail>}
        </>
      )}
    </Card>
  );
}

function InputForm({ block, dorkId }: { block: CardBlock<"input">; dorkId: string }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const [values, setValues] = useState<Record<string, string>>({});
  const { run, pending, answered, error } = useDecision();
  const ready = block.fields.every((f) => f.optional || !!values[f.name]);
  if (answered) return <Detail>Answered</Detail>;
  return (
    <>
      {block.fields.map((f) => (
        <View key={f.name} style={s.field}>
          <Text style={{ color: c.text }}>
            {f.label}
            {f.optional && " (optional)"}
          </Text>
          <TextInput
            accessibilityLabel={f.label}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!pending}
            keyboardType={f.kind === "email" ? "email-address" : f.kind === "otp" ? "number-pad" : "default"}
            textContentType={f.kind === "otp" ? "oneTimeCode" : undefined}
            secureTextEntry={f.kind === "secret"}
            placeholder={f.description}
            placeholderTextColor={c.muted}
            value={values[f.name] ?? ""}
            onChangeText={(value) => setValues((v) => ({ ...v, [f.name]: value }))}
            style={[s.input, { color: c.text, backgroundColor: c.background }]}
          />
          {f.url && (
            <View style={s.actions}>
              <LinkAction label="Open source" url={f.url} />
            </View>
          )}
        </View>
      ))}
      <Detail>The agent can use these values without seeing them.</Detail>
      <View style={s.actions}>
        <CardAction
          label="Dismiss"
          secondary
          disabled={pending}
          action={() =>
            void run(async () => {
              await actions.answerInput(dorkId, block.requestId, { dismiss: true });
              setValues({});
            })
          }
        />
        <CardAction
          label="Continue"
          disabled={!ready}
          pending={pending}
          action={() =>
            void run(async () => {
              await actions.answerInput(dorkId, block.requestId, { values: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "")) });
              setValues({});
            })
          }
        />
      </View>
      {!!error && <Detail error>{error}</Detail>}
    </>
  );
}

export function MacRequestCard({ block }: { block: CardBlock<"local"> }) {
  return (
    <Card icon="desktopcomputer" title="Computer access">
      <Detail>{block.reason}</Detail>
      {!!(block.command ?? block.path) && <Detail mono>{block.command ?? block.path}</Detail>}
      <Detail>{block.status === "pending" ? "Waiting for approval on your Mac" : block.status}</Detail>
    </Card>
  );
}

export function CrewCard({ block, onOpen }: { block: CardBlock<"crew">; onOpen: (id: string) => void }) {
  return (
    <Card icon="person.2" title={`${block.note ? "Note" : "Report"} ${block.direction === "in" ? "from" : "to"} ${block.peer.title}`}>
      <Detail>{block.text}</Detail>
      <View style={s.actions}>
        <CardAction label="Open session" secondary action={() => onOpen(block.peer.id)} />
      </View>
    </Card>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: radius.control, padding: 14, gap: 8, marginHorizontal: -6 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, fontSize: size.ui, fontWeight: "500", lineHeight: 21 },
  detail: { fontSize: size.small, lineHeight: 19 },
  mono: { fontFamily: size.mono },
  step: { flex: 1, gap: 2 },
  field: { gap: 4 },
  input: { minHeight: 44, paddingHorizontal: 10, borderRadius: radius.control },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: { borderRadius: radius.control, minHeight: 44 },
});
