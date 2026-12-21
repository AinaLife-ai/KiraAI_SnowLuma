import { describe, expect, it, vi } from 'vitest';
import {
    compareKslVersions,
    kslReleaseTag,
    kslVersionLabel,
    parseKslVersion,
} from '../src/update/ksl-version';
import { manifestVersion } from '../src/update/files';

vi.mock('@snowluma/common/version', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@snowluma/common/version')>()),
    APP_VERSION: '2.4.2',
    KSL_VERSION: 1,
}));

describe('KSL release versions', () => {
    it('parses `<base>-ksl.<n>` tags and plain upstream versions', () => {
        expect(parseKslVersion('v2.4.2-ksl.3')).toEqual({
            base: '2.4.2',
            ksl: 3,
            raw: '2.4.2-ksl.3',
        });
        expect(parseKslVersion('2.4.2-ksl.0')).toEqual({ base: '2.4.2', ksl: 0, raw: '2.4.2' });
        expect(parseKslVersion('v2.4.2')).toEqual({ base: '2.4.2', ksl: 0, raw: '2.4.2' });
        expect(parseKslVersion('v2.4.2+build.01')).toEqual({
            base: '2.4.2+build.01',
            ksl: 0,
            raw: '2.4.2+build.01',
        });
    });

    it.each(['', 'v', 'v2.4', 'v2.4.2-ksl', 'v2.4.2-ksl.x', 'v02.4.2-ksl.1', 42, null])(
        'rejects malformed version %j',
        (value) => {
            expect(parseKslVersion(value)).toBeNull();
        },
    );

    it('orders by base first, then by the KSL number', () => {
        const v = (s: string) => parseKslVersion(s)!;
        expect(compareKslVersions(v('2.4.2-ksl.2'), v('2.4.2-ksl.1'))).toBeGreaterThan(0);
        expect(compareKslVersions(v('2.4.2-ksl.1'), v('2.4.2-ksl.1'))).toBe(0);
        // A newer base always wins, even against a higher fork number.
        expect(compareKslVersions(v('2.5.0-ksl.1'), v('2.4.2-ksl.9'))).toBeGreaterThan(0);
        expect(compareKslVersions(v('2.4.1-ksl.9'), v('2.4.2-ksl.1'))).toBeLessThan(0);
        // A release without a fork number counts as KSL 0.
        expect(compareKslVersions(v('2.4.2-ksl.1'), v('2.4.2'))).toBeGreaterThan(0);
    });

    it('formats tags and labels with both versions', () => {
        const v = parseKslVersion('2.4.2-ksl.3')!;
        expect(kslReleaseTag(v)).toBe('v2.4.2-ksl.3');
        expect(kslVersionLabel(v)).toBe('2.4.2 · KSL 3');
        expect(kslVersionLabel(parseKslVersion('2.4.2')!)).toBe('2.4.2');
    });
});

describe('release manifest version string', () => {
    const mk = (version: string, ksl?: number) =>
        manifestVersion({ version, ...(ksl === undefined ? {} : { ksl }), target: 'linux-x64', entries: [] });

    it('combines base + ksl for old-style manifests and keeps composed ones verbatim', () => {
        expect(mk('2.4.2', 2)).toBe('2.4.2-ksl.2');
        expect(mk('2.4.2')).toBe('2.4.2');
        expect(mk('2.4.2-ksl.3', 3)).toBe('2.4.2-ksl.3');
        expect(mk('2.4.2-ksl.3')).toBe('2.4.2-ksl.3');
    });
});

