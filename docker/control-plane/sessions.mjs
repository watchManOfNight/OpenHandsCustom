import { createHash, randomBytes } from "node:crypto";

const digest = (value) => createHash("sha256").update(value).digest("hex");
export function cookieValue(header, name) {
  const values = (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  return values.length === 1 ? values[0].slice(name.length + 1) : null;
}
export function tenantOrigin(origin, tenantId) {
  const url = new URL(origin);
  url.hostname = `u-${tenantId.slice(0, 40)}.${url.hostname}`;
  return url.origin;
}
export class SessionStore {
  #entries = new Map();
  issue(value, lifetimeMs) {
    this.sweep();
    if (this.#entries.size >= 1000) throw new Error("Session capacity reached");
    const token = randomBytes(32).toString("base64url");
    this.#entries.set(digest(token), {
      ...value,
      expires: Date.now() + lifetimeMs,
    });
    return token;
  }
  get(token) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token))
      return null;
    const entry = this.#entries.get(digest(token));
    if (!entry || entry.expires <= Date.now()) {
      this.remove(token);
      return null;
    }
    return entry;
  }
  take(token) {
    const value = this.get(token);
    this.remove(token);
    return value;
  }
  remove(token) {
    if (typeof token === "string") this.#entries.delete(digest(token));
  }
  sweep() {
    for (const [key, value] of this.#entries)
      if (value.expires <= Date.now()) this.#entries.delete(key);
  }
}
