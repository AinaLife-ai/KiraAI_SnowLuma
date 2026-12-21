import { positiveIntEnv } from '@snowluma/common/env';

/**
 * Default wait for a QQ reply when the caller does not pass one.
 *
 * Deliberately shorter than the ~10s an OneBot client typically allows, so the
 * client always observes the failure first and can act on it (log, retry, skip)
 * instead of us sitting on a request the caller has already abandoned.
 * (KiraAI's `send_action` uses exactly 10.0s.) Callers that know their own
 * budget — e.g. the 5s private-file lookup — pass an explicit timeout instead.
 */
export const DEFAULT_PACKET_TIMEOUT_MS = 8_000;

export function packetTimeoutMs(env?: NodeJS.ProcessEnv): number {
    return positiveIntEnv('SNOWLUMA_PACKET_TIMEOUT_MS', DEFAULT_PACKET_TIMEOUT_MS, { env });
}
