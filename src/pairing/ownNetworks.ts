import { networkInterfaces } from "node:os";
import { isNonPublicAddress } from "../enforce/egressAllowlist.js";
import { ipv4CidrRange } from "../studio/clientAddress.js";

export interface OwnNetwork {
  /** For example 192.168.1.0/24. */
  readonly cidr: string;
  /** The address of this computer in it. */
  readonly address: string;
}

const dotted = (value: number): string => [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");

/** One address of a network, for example 192.168.1.5/24, as the network itself. Null when more than this network could come. */
function network(address: string, prefix: number): OwnNetwork | null {
  // A line to one other computer (/31, /32) is no network, and the addresses that a computer gives itself lead nowhere.
  const range = prefix >= 8 && prefix <= 30 && !address.startsWith("169.254.") ? ipv4CidrRange(`${address}/${prefix}`) : null;
  return range && [address, ...range.map(dotted)].every(isNonPublicAddress) ? { cidr: `${dotted(range[0])}/${prefix}`, address } : null;
}

/** The networks of this computer that AMC may open itself to: IPv4, and never an address that everybody on the internet could reach. */
export function ownNetworks(read: typeof networkInterfaces = networkInterfaces): OwnNetwork[] {
  const all = Object.values(read()).flatMap((addresses) => addresses ?? [])
    .flatMap(({ family, internal, address, cidr }) => family === "IPv4" && !internal && cidr ? [network(address, Number(cidr.split("/")[1]))] : [])
    .filter((one) => one !== null);
  return all.filter(({ cidr }, index) => all.findIndex((other) => other.cidr === cidr) === index);
}

/** The own networks in words, for a person who has to choose one in the terminal. */
export function networkWords(networks: readonly OwnNetwork[] = ownNetworks()): string {
  return networks.length === 0 ? "AMC sees no network of its own on this computer now."
    : `Your networks: ${networks.map(({ cidr, address }) => `${cidr} (this computer is ${address} there)`).join(", ")}.`;
}
