import { lookup } from 'node:dns/promises';
import { isTailnetOrLoopbackAddress } from './request-guard';

/**
 * Opt-in access from the owner's other Tailscale devices.
 *
 * TAILNET_HOST (in .env.local) lists this machine's Tailscale names, comma
 * separated, e.g. `mac-mini-von-emad,mac-mini-von-emad.tail28833e.ts.net`.
 * When set, the server listens on the Tailscale address the first name
 * resolves to (never on all interfaces: Wi-Fi neighbours could then send any
 * Host header), Vite accepts those names, and /api serves them.
 */

export function parseTailnetHosts(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[a-z0-9.-]+$/i.test(s));
}

/** The Tailscale address to listen on, or an error if the name is not on the tailnet. */
export async function resolveTailnetAddress(hosts: readonly string[]): Promise<string> {
  const { address } = await lookup(hosts[0], { family: 4 });
  if (!isTailnetOrLoopbackAddress(address) || address.startsWith('127.')) {
    throw new Error(
      `TAILNET_HOST: ${hosts[0]} resolves to ${address}, which is not a Tailscale address (100.64.0.0/10).`,
    );
  }
  return address;
}
