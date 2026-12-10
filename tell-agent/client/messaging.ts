import { type AgentEntry, matches, type PaseoApi, title } from "./agents";

export type TellArguments = {
  target: string;
  /** Null when the command names only a target. */
  message: string | null;
  interrupt: boolean;
  open: boolean;
};

export type TargetResolution =
  | { kind: "match"; entry: AgentEntry }
  | { kind: "none" }
  | { kind: "ambiguous"; entries: AgentEntry[] };

// A closed agent has no live runtime, but a send resumes it. Archived agents are excluded.
export function isMessageable(entry: AgentEntry, sourceAgentId: string): boolean {
  const agent = entry.agent;
  return agent.id !== sourceAgentId && !agent.archivedAt;
}

export function messageTargets(
  entries: readonly AgentEntry[],
  sourceAgentId: string,
  query: string,
): AgentEntry[] {
  const needle = query.trim().replace(/^@/, "").toLowerCase();
  return entries
    .filter((entry) => isMessageable(entry, sourceAgentId) && matches(entry, needle))
    .sort((left, right) => {
      const leftTitle = title(left).toLowerCase();
      const rightTitle = title(right).toLowerCase();
      const leftExact = left.agent.id.toLowerCase() === needle || leftTitle === needle;
      const rightExact = right.agent.id.toLowerCase() === needle || rightTitle === needle;
      if (leftExact !== rightExact) return leftExact ? -1 : 1;
      return Date.parse(right.agent.updatedAt) - Date.parse(left.agent.updatedAt);
    });
}

export function resolveMessageTarget(
  entries: readonly AgentEntry[],
  sourceAgentId: string,
  query: string,
): TargetResolution {
  const needle = query.trim().replace(/^@/, "").toLowerCase();
  if (!needle) return { kind: "none" };
  const candidates = entries.filter((entry) => isMessageable(entry, sourceAgentId));
  const idMatches = candidates.filter((entry) => entry.agent.id.toLowerCase().startsWith(needle));
  if (idMatches.length === 1) return { kind: "match", entry: idMatches[0] as AgentEntry };
  if (idMatches.length > 1) return { kind: "ambiguous", entries: idMatches };
  const titleMatches = candidates.filter((entry) => title(entry).toLowerCase() === needle);
  if (titleMatches.length === 1) return { kind: "match", entry: titleMatches[0] as AgentEntry };
  if (titleMatches.length > 1) return { kind: "ambiguous", entries: titleMatches };
  const fuzzyMatches = messageTargets(candidates, sourceAgentId, needle);
  if (fuzzyMatches.length === 1) return { kind: "match", entry: fuzzyMatches[0] as AgentEntry };
  if (fuzzyMatches.length > 1) return { kind: "ambiguous", entries: fuzzyMatches };
  return { kind: "none" };
}

const FLAG = /^--(interrupt|open)(?:\s+|$)/;

export function parseTellArguments(args: string): TellArguments | null {
  const flags = new Set<string>();
  let rest = args.trimStart();
  for (let flag = FLAG.exec(rest); flag; flag = FLAG.exec(rest)) {
    flags.add(flag[1] as string);
    rest = rest.slice(flag[0].length);
  }
  const separator = rest.indexOf("::");
  const target = (separator < 0 ? rest : rest.slice(0, separator)).trim();
  const message = separator < 0 ? null : rest.slice(separator + 2).trim();
  if (!target || message === "") return null;
  return { target, message, interrupt: flags.has("interrupt"), open: flags.has("open") };
}

export function formatTellInstruction(targetAgentId: string, message: string): string {
  return `tell ${targetAgentId}: ${message.trim()}`;
}

/**
 * Asks the source agent to forward `message` to `target`. Refuses while the target has a message
 * queued for the source: the two are already talking, and a reply now can bounce back and forth.
 * An explicit `interrupt` skips that check.
 */
export async function sendTell(
  paseo: PaseoApi,
  sourceAgentId: string,
  target: AgentEntry,
  message: string,
  interrupt = false,
): Promise<void> {
  const source = paseo.agents.ref(sourceAgentId);
  if (!interrupt) {
    const { items } = await source.queue.list();
    const replying = items.some(
      (item) => item.sender.kind === "agent_message" && item.sender.agentId === target.agent.id,
    );
    if (replying) {
      throw new Error(
        `${title(target)} has a message waiting for this agent. Let it arrive before telling ${title(target)} back, or use --interrupt to tell it now.`,
      );
    }
  }
  // Steer adds to a running turn; `interrupt` replaces it.
  await source.send(formatTellInstruction(target.agent.id, message), {
    activeTurnBehavior: interrupt ? "interrupt" : "steer",
  });
}

/** What the source agent does with a steered instruction, from its status when it was sent. */
export function deliveryNote(targetTitle: string, sourceStatus: string | null | undefined): string {
  return sourceStatus === "running"
    ? `Current agent is busy. It tells ${targetTitle} at its next step.`
    : `Asked current agent to tell ${targetTitle}`;
}
