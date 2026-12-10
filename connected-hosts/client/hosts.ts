import type { HostAdd, HostDirectory, HostSummary, HostUpdate } from "@getpaseo/protocol/hosts";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { useCallback, useEffect, useState } from "react";

export const SCREEN_ID = "connected-hosts";
export const HOST_SCREEN_ID = "connected-host";
export const OPEN_ACTION = "open";
export const ADD_ACTION = "add";

/** The slice of the plugin's `usePaseo()` client that follows the saved hosts. */
export interface HostsApi {
  hosts: {
    observe(): {
      subscribe(observer: {
        snapshot(directory: HostDirectory): void;
        update(message: SessionOutboundMessage): void;
        error(cause: unknown): void;
      }): () => void;
      release(): Promise<void>;
    };
  };
}

export type Built<T> = { ok: true; value: T } | { ok: false; error: string };

/** Prefers the daemon's `userMessage` over the transport message, which appends request details. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const { userMessage } = error as Error & { userMessage?: unknown };
    return typeof userMessage === "string" && userMessage ? userMessage : error.message;
  }
  return String(error);
}

/** One `key=value` per line. Blank lines are skipped; the value may contain `=`. */
export function parseMetadata(text: string): Built<Record<string, string>> {
  const metadata: Record<string, string> = {};
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.indexOf("=");
    const key = at < 0 ? "" : line.slice(0, at).trim();
    if (!key) return { ok: false, error: `Metadata line ${index + 1} needs the form key=value.` };
    metadata[key] = line.slice(at + 1).trim();
  }
  return { ok: true, value: metadata };
}

export function formatMetadata(metadata: Record<string, string>): string {
  return Object.keys(metadata)
    .sort()
    .map((key) => `${key}=${metadata[key]}`)
    .join("\n");
}

export function hostName(host: HostSummary): string {
  return host.label ?? host.targetDescription;
}

// COMPAT(connectedClients): Paseo 0.19+ daemons report these; older ones omit them.
export function hostChips(host: HostSummary): string[] {
  return [...(host.version ? [`Paseo ${host.version}`] : []), ...(host.permissions ?? [])];
}

export interface Normalized {
  connection: string;
  /** Why the text was rewritten, or why a likely rewrite was skipped. */
  note?: string;
  error?: string;
}

// A DNS name or IPv4 address, and a user name; neither may start with `-`, which ssh reads as an option.
const HOSTNAME = "[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?";
const USER = String.raw`\w[\w.-]*@`;
const SSH_COMMAND = new RegExp(String.raw`^ssh\s+(?:-p\s*(\d+)\s+)?((?:${USER})?${HOSTNAME})$`);
// Bare `user@host` only for a dotless name or an IPv4 address; `user@example.com` reads as email.
const BARE_SSH = new RegExp(
  String.raw`^${USER}(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$`,
);

/**
 * Rewrites pasted text the daemon would reject into a form it accepts: an `ssh [-p port] host`
 * command or a bare `user@host` (dotless host or IPv4) becomes `ssh://`, and a bare http(s) origin
 * becomes its WebSocket origin. A URL with a path, query, hash or credentials is left as pasted,
 * since an origin would silently drop them. An ssh user or host starting with `-` is rejected so it
 * can never reach ssh as an option. Only a matching surrounding quote pair is stripped.
 */
export function normalizeConnection(text: string): Normalized {
  const trimmed = text.trim();
  const quoted = /^(["'`])(.*)\1$/s.exec(trimmed) ?? /^<()(.*)>$/s.exec(trimmed);
  const input = (quoted ? quoted[2].trim() : trimmed).replace(/^ssh:\/\//i, "ssh://");
  const ssh = SSH_COMMAND.exec(input);
  if (ssh) return { connection: `ssh://${ssh[2]}${ssh[1] ? `:${ssh[1]}` : ""}` };
  if (unsafeSshTarget(input)) return { connection: input, error: SSH_TARGET_ERROR };
  if (BARE_SSH.test(input)) return { connection: `ssh://${input}` };
  if (/^[^\s/:@]+@[^\s/:@]+$/.test(input)) {
    return { connection: input, note: "Looks like an email address. Use ssh://user@host for SSH." };
  }
  if (/^https?:\/\//i.test(input)) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      return { connection: input };
    }
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      return {
        connection: input,
        note: "Left as pasted: a ws:// origin would drop this URL's path, query or credentials.",
      };
    }
    if (url.protocol === "https:") return { connection: `wss://${url.host}` };
    return {
      connection: `ws://${url.host}`,
      note: "Plain http maps to unencrypted ws://. Use https for an encrypted connection.",
    };
  }
  return { connection: input };
}

export const SSH_TARGET_ERROR =
  "Enter ssh as ssh://user@host: one '@', no spaces, and no user or host starting with '-'.";

/**
 * True when ssh could read part of the target as an option. The target of an `ssh [-p port] ...`
 * command must be one argument. For it, `ssh://` and a bare `user@host`, the authority is
 * percent-decoded and split on every '@': more than one '@', any whitespace, or any segment
 * starting with '-' is unsafe.
 */
function unsafeSshTarget(input: string): boolean {
  const command = /^ssh\s+(?:-p\s*\d+\s+)?(.*)$/is.exec(input);
  const scheme = input.startsWith("ssh://");
  if (!command && !scheme && (input.includes("://") || !input.includes("@"))) return false;
  if (scheme && unsafeSshUrl(input)) return true;
  const raw = command ? command[1] : (scheme ? input.slice(6) : input).split(/[/?#]/)[0];
  let authority = raw;
  try {
    authority = decodeURIComponent(raw);
  } catch {}
  const parts = authority.split("@");
  return /\s/.test(authority) || parts.length > 2 || parts.some((part) => part.startsWith("-"));
}

/** A second, independent check through the WHATWG URL parser, which sees what a URL consumer sees. */
function unsafeSshUrl(input: string): boolean {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return true;
  }
  let user = url.username;
  try {
    user = decodeURIComponent(user);
  } catch {}
  return (
    !url.hostname || url.hostname.startsWith("-") || user.includes("@") || user.startsWith("-")
  );
}

export interface AddForm {
  connection: string;
  label: string;
  metadata: string;
  sourceKey: string;
}

export function buildAddInput(form: AddForm): Built<HostAdd> {
  const { connection, error } = normalizeConnection(form.connection);
  if (error) return { ok: false, error };
  if (!connection)
    return { ok: false, error: "Enter a connection, such as host:6767 or ssh://user@host." };
  const metadata = parseMetadata(form.metadata);
  if (!metadata.ok) return metadata;
  const input: HostAdd = { connection };
  const label = form.label.trim();
  if (label) input.label = label;
  if (Object.keys(metadata.value).length > 0) input.metadata = metadata.value;
  const sourceKey = form.sourceKey.trim();
  if (sourceKey) input.sourceKey = sourceKey;
  return { ok: true, value: input };
}

export interface EditForm {
  label: string;
  metadata: string;
  /** Write-only: blank leaves the saved connection untouched. */
  connection: string;
  replaceIdentity: boolean;
}

/**
 * Sends only what the user changed. A field still equal to its prefilled text is never parsed or
 * sent, so values the form cannot round-trip (padding, `=` in a key) are not rewritten and a
 * label-only edit never asks for metadata permission.
 */
export function buildUpdatePatch(host: HostSummary, form: EditForm): Built<HostUpdate> {
  const patch: HostUpdate = {};
  if (form.label !== (host.label ?? "")) {
    const label = form.label.trim() || null;
    if (label !== host.label) patch.label = label;
  }
  if (form.metadata !== formatMetadata(host.metadata)) {
    const metadata = parseMetadata(form.metadata);
    if (!metadata.ok) return metadata;
    if (formatMetadata(metadata.value) !== formatMetadata(host.metadata)) {
      patch.metadata = metadata.value;
    }
  }
  const { connection, error } = normalizeConnection(form.connection);
  if (error) return { ok: false, error };
  if (connection) {
    patch.connection = connection;
    if (form.replaceIdentity) patch.replaceIdentity = true;
  }
  return { ok: true, value: patch };
}

export function directoryFromMessage(message: SessionOutboundMessage): HostDirectory | null {
  return message.type === "hosts.changed" ? message.payload.directory : null;
}

export interface DirectoryHandlers {
  onDirectory(directory: HostDirectory): void;
  onError(message: string): void;
}

/**
 * Follows the selected daemon's saved hosts and returns the cleanup. `observe()` throws
 * synchronously when the daemon is offline or too old, so that is reported like any other failure.
 */
export function observeDirectory(paseo: HostsApi, handlers: DirectoryHandlers): () => void {
  try {
    const subscription = paseo.hosts.observe();
    const stop = subscription.subscribe({
      snapshot: handlers.onDirectory,
      update: (message) => {
        const directory = directoryFromMessage(message);
        if (directory) handlers.onDirectory(directory);
      },
      error: (cause) => handlers.onError(errorMessage(cause)),
    });
    return () => {
      stop();
      void subscription.release();
    };
  } catch (cause) {
    handlers.onError(errorMessage(cause));
    return () => {};
  }
}

export interface HostDirectoryState {
  directory: HostDirectory | null;
  error: string | null;
  /** Subscribes again after a failure. */
  retry(): void;
}

/** Live view of the selected daemon's saved hosts. Resets when the selected host changes. */
export function useHostDirectory(paseo: HostsApi): HostDirectoryState {
  const [directory, setDirectory] = useState<HostDirectory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setDirectory(null);
    setError(null);
    return observeDirectory(paseo, {
      onDirectory: (next) => {
        setDirectory(next);
        setError(null);
      },
      onError: setError,
    });
  }, [paseo, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return { directory, error, retry };
}
