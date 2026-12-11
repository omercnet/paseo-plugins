const CREDENTIAL_ENV_NAME =
  /(?:^|_)(?:API_KEY|ACCESS_KEY|ACCESS_TOKEN|AUTH|AUTHORIZATION|COOKIE|CREDENTIAL|CREDENTIALS|OAUTH|PASSWORD|PRIVATE_KEY|REFRESH_TOKEN|SECRET|SESSION_TOKEN|TOKEN)(?:$|_)/iu;

export function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** Values of credential-named variables in `env`, to redact from text shown to the user. */
export function credentialValues(env: Readonly<Record<string, string>>): readonly string[] {
  const values: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (CREDENTIAL_ENV_NAME.test(name) && utf8Bytes(value) >= 4) values.push(value);
  }
  return values;
}

export function truncateUtf8(value: string, maxBytes: number): string {
  if (utf8Bytes(value) <= maxBytes) return value;
  const suffix = "<truncated>";
  const suffixBytes = utf8Bytes(suffix);
  if (maxBytes <= 0) return "";
  if (maxBytes < suffixBytes) return suffix.slice(0, Math.floor(maxBytes));

  const bytes = Buffer.from(value, "utf8");
  let end = Math.min(maxBytes - suffixBytes, bytes.byteLength);
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return `${bytes.subarray(0, end).toString("utf8")}${suffix}`;
}

export class OmpPublicError extends Error {
  override readonly name = "OmpPublicError";
}
