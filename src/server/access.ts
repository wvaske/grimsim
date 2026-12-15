/** Who may change the Sources (game and save locations, the SSH host). The app has no sign-in, so this is by network position. */

export interface AccessConfig {
  /** Allow Sources to be changed from other machines on a private network, not just this one. */
  remoteSources?: boolean;
  /** Extra names this app is reached by (e.g. "grimsim.lan") that may be used to change Sources. */
  trustedHosts?: string[];
}

export interface Caller {
  /** Socket address of the client. */
  from: string;
  /** Host header. */
  host: string;
  /** Origin header, when the browser sent one. */
  origin?: string;
}

const strip = (a: string) => a.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '');
/** The four numbers of a complete IPv4 address, or undefined for anything else (names included). */
function ipv4(a: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  const parts = m?.slice(1).map(Number);
  return parts && parts.every((x) => x <= 255) ? parts : undefined;
}
const loopback = (a: string) => {
  const s = strip(a);
  return s === '::1' || ipv4(s)?.[0] === 127;
};
/** Loopback, RFC 1918, link-local and unique-local addresses. */
export function privateAddress(a: string): boolean {
  const s = strip(a);
  if (loopback(s)) return true;
  const v4 = ipv4(s);
  if (v4) {
    const [x, y] = v4;
    return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  return /^f[cd][0-9a-f]{2}:/.test(s) || /^fe[89ab][0-9a-f]:/.test(s);
}

const hostName = (h: string) => h.trim().toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');

/** Why this caller may not change the Sources, or undefined when it may. */
export function sourcesChangeProblem(c: Caller, cfg: AccessConfig): string | undefined {
  const name = hostName(c.host);
  const local = loopback(c.from) && (name === 'localhost' || loopback(name));
  if (!local) {
    if (cfg.remoteSources !== true) return 'Sources can only be changed from the machine grimsim runs on. To allow other machines on your network, set "remoteSources": true in grimsim.config.json and restart.';
    if (!privateAddress(c.from)) return 'Sources can only be changed from a private network address.';
    // The name check stops a web page elsewhere from reaching this through a name it points at this machine.
    const trusted = (Array.isArray(cfg.trustedHosts) ? cfg.trustedHosts : []).filter((h): h is string => typeof h === 'string').map((h) => h.toLowerCase());
    if (!(name === 'localhost' || privateAddress(name) || trusted.includes(name))) return `Sources cannot be changed through the name "${name}". Use the machine's address, or add the name to "trustedHosts" in grimsim.config.json and restart.`;
  }
  // A browser says which page is asking: it has to be this app's own page.
  if (c.origin !== undefined) {
    let originHost = '';
    try {
      originHost = new URL(c.origin).host.toLowerCase();
    } catch {
      /* "null" and other opaque origins */
    }
    if (originHost !== c.host.trim().toLowerCase()) return 'Sources can only be changed from the grimsim page itself.';
  }
  return undefined;
}
