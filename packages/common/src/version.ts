import manifest from '../../../package.json' with { type: 'json' };

/** Upstream SnowLuma base version this build is based on (e.g. `2.4.2`). */
export const APP_VERSION = manifest.version;

/**
 * KiraAI SnowLuma (KSL) fork release number — tracked independently from the
 * upstream base version. Bump it for every fork-only release, even when the
 * base version did not change. Release tags combine both:
 * `v<APP_VERSION>-ksl.<KSL_VERSION>` (e.g. `v2.4.2-ksl.1`).
 */
export const KSL_VERSION = 2;

/** GitHub repository (`owner/name`) that publishes KSL releases. */
export const KSL_REPO = 'znq19/KiraAI_SnowLuma';

/**
 * Version string used for update checks / manifests of this build:
 * `<base>-ksl.<n>` (or just `<base>` when the fork number is 0).
 */
export const APP_RELEASE_VERSION =
    KSL_VERSION > 0 ? `${APP_VERSION}-ksl.${KSL_VERSION}` : APP_VERSION;

/** Release tag of this build, e.g. `v2.4.2-ksl.1`. */
export const KSL_RELEASE_TAG = `v${APP_VERSION}-ksl.${KSL_VERSION}`;

/** Human-readable label combining the base and the fork version. */
export const KSL_VERSION_LABEL = `${APP_VERSION} · KSL ${KSL_VERSION}`;
