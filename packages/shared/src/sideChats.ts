export type SideChatSummary = { id: string; title: string };

export type SideChatMessage = { id: string; role: "user" | "assistant"; text: string };

export type SideChatView = SideChatSummary & {
  messages: SideChatMessage[];
  running: boolean;
  error?: string;
};
