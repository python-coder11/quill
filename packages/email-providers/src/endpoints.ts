import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Endpoint } from '@quill/shared';
import ipaddr from 'ipaddr.js';

export interface ResolvedEndpoint extends Endpoint {
  address: string;
  servername: string | undefined;
}

export function isPublicAddress(address: string) {
  return (
    ipaddr.isValid(address) && ipaddr.process(address).range() === 'unicast'
  );
}

export async function resolveEndpoint(
  endpoint: Endpoint,
  service: 'imap' | 'smtp',
  allowLocal: boolean,
): Promise<ResolvedEndpoint> {
  const localPort = service === 'imap' ? 3143 : 3025;
  if (
    allowLocal &&
    ['127.0.0.1', 'localhost'].includes(endpoint.host) &&
    endpoint.port === localPort &&
    endpoint.security === 'none'
  ) {
    return { ...endpoint, address: '127.0.0.1', servername: undefined };
  }

  if (endpoint.security === 'none') throw new Error('TLS is required');
  const dnsTimeout = AbortSignal.timeout(4000);
  const addresses = await new Promise<string[]>((resolve, reject) => {
    const abort = () => reject(new Error('DNS lookup timed out'));
    dnsTimeout.addEventListener('abort', abort, { once: true });
    const found = isIP(endpoint.host)
      ? Promise.resolve([{ address: endpoint.host }])
      : lookup(endpoint.host, { all: true });
    found
      .then((records) => resolve(records.map(({ address }) => address)), reject)
      .finally(() => dnsTimeout.removeEventListener('abort', abort));
  });

  const address = addresses.find((item) => isIP(item) === 4) ?? addresses[0];
  if (!address || addresses.some((item) => !isPublicAddress(item))) {
    throw new Error('The mail server must have a public IP address');
  }
  return {
    ...endpoint,
    address,
    servername: isIP(endpoint.host) ? undefined : endpoint.host,
  };
}
