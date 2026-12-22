export type TrustedClientIpEnv = {
  TRUSTED_CLIENT_IP_PROVIDER?: string;
  NETLIFY?: string;
  VERCEL?: string;
};

export function resolveTrustedClientIpHeader(env?: TrustedClientIpEnv): string | null;

export function getTrustedClientIp(
  headers: { get(name: string): string | null },
  env?: TrustedClientIpEnv,
): string | null;

export function clientNetwork(ip: string): string;

export function getTrustedVercelClientIp(headers: {
  get(name: string): string | null;
}): string | null;
