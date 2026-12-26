import { useHosts } from "@getpaseo/plugin/client";
import { useQueries } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { type HostReading, hostReadings } from "../shared/fleet";
import type { Usage } from "../shared/usage";
import { POLL_MS } from "./usage";

interface Member {
  key: string;
  load: () => Promise<Usage>;
}

interface Fleet {
  members: readonly Member[];
  listeners: Set<() => void>;
  joined: number;
}

/** How long a host may take to answer before its last numbers no longer count as current. */
export const ANSWER_MS = 3 * POLL_MS;

// Paseo runs this bundle once per connected host, and a plugin can only call its own host. The
// instances meet here so one screen can read them all. Hosts may run different versions of Top:
// change the shape only together with the name.
const FLEET = Symbol.for("paseo-top.fleet.1");

function fleet(): Fleet {
  const shared = globalThis as { [FLEET]?: Fleet };
  shared[FLEET] ??= { members: [], listeners: new Set(), joined: 0 };
  return shared[FLEET];
}

function setMembers(members: readonly Member[]) {
  const shared = fleet();
  shared.members = members;
  for (const listener of shared.listeners) listener();
}

/** Lets the all-hosts screen read this instance's host; returns the cleanup. */
export function joinFleet(load: Member["load"]): () => void {
  const shared = fleet();
  shared.joined += 1;
  const member = { key: String(shared.joined), load };
  setMembers([...shared.members, member]);
  return () => setMembers(fleet().members.filter((other) => other !== member));
}

function subscribe(listener: () => void) {
  const { listeners } = fleet();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const members = () => fleet().members;

/** A host can hang without disconnecting. Failing the read is what takes its old numbers down. */
async function answer(load: Member["load"]): Promise<Usage> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The host did not answer in time")), ANSWER_MS);
  });
  try {
    return await Promise.race([load(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Every host the app knows with its current usage, polled only while a component shows it. */
export function useFleet(): HostReading[] {
  const hosts = useHosts();
  const readings = useQueries({
    queries: useSyncExternalStore(subscribe, members, members).map(({ key, load }) => ({
      queryKey: ["top", "fleet", key],
      queryFn: () => answer(load),
      refetchInterval: POLL_MS,
      retry: false,
    })),
  });
  return hostReadings(
    hosts.map(({ serverId, label, status }) => ({ serverId, label, online: status === "online" })),
    readings,
  );
}
