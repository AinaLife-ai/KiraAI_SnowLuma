import { compareVersions, parseVersion } from '@snowluma/common/semver';

/**
 * A KSL release version: the upstream SnowLuma base version plus the fork's
 * own release number.
 *
 *   `v2.4.2-ksl.3` → { base: '2.4.2', ksl: 3, raw: '2.4.2-ksl.3' }
 *   `v2.4.2`       → { base: '2.4.2', ksl: 0, raw: '2.4.2' }   (no fork number)
 *
 * Ordering is base-first: a newer base always wins; with equal bases the higher
 * KSL number wins. That lets one release stream carry both “upstream sync”
 * releases and “fork-only” releases without one hiding the other.
 */
export interface KslVersion {
    /** Base SemVer (may carry prerelease/build metadata, as upstream allows). */
    base: string;
    /** Fork release number; 0 when the version has no `-ksl.N` suffix. */
    ksl: number;
    /** Canonical string: `<base>-ksl.<n>` or `<base>`. */
    raw: string;
}

const KSL_SUFFIX = /^(.*)-ksl\.(\d+)$/;

/** Parse a release tag (with or without the leading `v`) or a bare version. */
export function parseKslVersion(value: unknown): KslVersion | null {
    if (typeof value !== 'string' || value.length === 0) {
        return null;
    }

    const text = value.startsWith('v') ? value.slice(1) : value;
    let base = text;
    let ksl = 0;
    const match = KSL_SUFFIX.exec(text);

    if (match) {
        base = match[1]!;
        ksl = Number(match[2]);
    } else if (/-ksl(\.|$)/i.test(text)) {
        // A `-ksl` marker that is not a well-formed `-ksl.<n>` suffix.
        return null;
    }

    if (!Number.isSafeInteger(ksl) || ksl < 0 || !parseVersion(base)) {
        return null;
    }

    return { base, ksl, raw: ksl > 0 ? `${base}-ksl.${ksl}` : base };
}

/** The release tag for a version, e.g. `v2.4.2-ksl.3`. */
export function kslReleaseTag(version: KslVersion): string {
    return `v${version.raw}`;
}

/** Positive when `a` is newer than `b`. */
export function compareKslVersions(a: KslVersion, b: KslVersion): number {
    const byBase = compareVersions(a.base, b.base);

    if (byBase !== 0) {
        return byBase;
    }

    return Math.sign(a.ksl - b.ksl);
}

/** Short label for a KSL version, e.g. `2.4.2 · KSL 3` or `2.4.2`. */
export function kslVersionLabel(version: KslVersion): string {
    return version.ksl > 0 ? `${version.base} · KSL ${version.ksl}` : version.base;
}
