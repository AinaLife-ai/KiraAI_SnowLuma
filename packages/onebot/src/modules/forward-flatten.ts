/**
 * Nested merged-forward flattening for `get_forward_msg` (KiraAI compatibility).
 *
 * KiraAI renders a OneBot message as plain text; a nested `forward` card inside
 * a forward node would otherwise come back as an opaque id it cannot resolve
 * on its own. When enabled (global setting `flattenNestedForward`, WebUI →
 * 设置 → 全局配置), every nested card is expanded in place into indented text
 * lines so the client learns what the card says without extra round trips.
 *
 * Media stays adjacent to its own message (not hoisted to the end); each level
 * of nesting is wrapped by `┌─嵌套转发#N` / `└─嵌套转发#N结束` markers and the
 * depth is capped (default 4, hard cap 4 via `normalizeDepth`).
 */

import type { ForwardNodePayload } from '@snowluma/protocol/events';
import { createLogger } from '@snowluma/common/logger';
import type { JsonArray, JsonObject, JsonValue } from '../types';
import { elementsToOneBotSegments } from '../event-converter/to-segment';
import type { OneBotInstanceContext } from '../instance-context';

const log = createLogger('OneBot.ForwardFlatten');

const MEDIA_PLACEHOLDER: Record<string, string> = {
    image: '[图片]',
    record: '[语音]',
    video: '[视频]',
};

export type ForwardMediaMode = 'all' | 'none' | 'nested';

export interface FlattenForwardOptions {
    /** How many nested layers to expand (0 = collapsed, capped at 4). */
    maxDepth?: unknown;
    /**
     * How media inside forward layers is emitted:
     *   all    – always keep the media segment;
     *   none   – always as a text placeholder;
     *   nested – keep at the outermost level, placeholder deeper inside.
     */
    mediaMode?: ForwardMediaMode;
    /** Layer ids already on the expansion stack (cycle guard). */
    seen?: Set<string>;
}

/** Indentation for a given nesting depth, emitted into the text lines. */
function indent(depth: number): string {
    return depth === 0 ? '' : '  '.repeat(depth + 1);
}

/** The `type` discriminant of a segment, or '' when the value is not an
 *  object-shaped segment. */
function segType(segment: JsonValue | JsonObject | undefined): string {
    if (segment === null || typeof segment !== 'object' || Array.isArray(segment)) {
        return '';
    }

    const type = (segment as JsonObject).type;
    return typeof type === 'string' ? type : '';
}

function isMediaSegment(segment: JsonValue | JsonObject | undefined): boolean {
    const type = segType(segment);
    return type === 'image' || type === 'record' || type === 'video';
}

function mediaAsPlaceholder(mode: ForwardMediaMode, depth: number): boolean {
    if (mode === 'all') {
        return false;
    }

    if (mode === 'none') {
        return true;
    }

    return depth > 0;
}

/** A flattened line rides as an ordinary `text` segment, so the client's
 *  existing renderer handles it with no special casing. */
function line(text: string): JsonObject {
    return { type: 'text', data: { text } };
}

function readForwardId(segment: JsonValue | JsonObject | undefined): string {
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)) {
        return '';
    }

    const data = (segment as JsonObject).data;

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return '';
    }

    for (const key of ['id', 'res_id', 'forward_id']) {
        const value = (data as JsonObject)[key];

        if (typeof value === 'string' && value.trim()) {
            return value.trim();
        }

        if (typeof value === 'number' && Number.isFinite(value)) {
            return String(value);
        }
    }

    return '';
}

/** One-line preview used whenever a layer cannot (or should not) be expanded,
 *  so the client still learns *something* about the nested card. */
function previewText(nodes: ForwardNodePayload[] | null): string {
    if (!nodes || nodes.length === 0) {
        return '[嵌套转发] 聊天记录';
    }

    const parts: string[] = [];
    const seen = new Set<string>();

    for (const node of nodes.slice(0, 4)) {
        const name = (node.nickname ?? '').trim() || (node.userUin ? String(node.userUin) : '');

        if (!name || seen.has(name)) {
            continue;
        }

        seen.add(name);
        parts.push(name);
    }

    if (parts.length === 0) {
        return '[嵌套转发] 聊天记录';
    }

    return `[嵌套转发] ${parts.join('、')}`;
}

interface FlattenOpts {
    maxDepth: number;
    mediaMode: ForwardMediaMode;
}

/** Expand one nested `forward` card into indented text lines plus interleaved
 *  media segments. `depth` is the nesting level of the node the card sits on
 *  (0 = outermost). Every exit path returns renderable segments. */
async function expandNestedForward(
    ref: OneBotInstanceContext,
    segment: JsonValue | JsonObject,
    depth: number,
    opts: FlattenOpts,
    seen: Set<string>,
): Promise<JsonArray> {
    const mark = indent(depth);
    const nodeIndent = `${mark}  `;
    const resId = readForwardId(segment);
    const placeholder = (): JsonArray => [line(`${mark}${previewText(null)}`)];

    if (!resId || depth + 1 > opts.maxDepth || seen.has(resId)) {
        return placeholder();
    }

    let innerNodes: ForwardNodePayload[];

    try {
        innerNodes = await ref.bridge.apis.forward.fetch(resId);
    } catch (error) {
        log.warn(
            'nested forward expand failed for id=%s depth=%d: %s',
            resId,
            depth,
            error instanceof Error ? error.message : String(error),
        );
        return placeholder();
    }

    if (!Array.isArray(innerNodes) || innerNodes.length === 0) {
        return placeholder();
    }

    seen.add(resId);
    const level = Math.min(depth + 1, 9);
    const out: JsonArray = [line(`${mark}┌─嵌套转发#${level}`)];

    await appendNodeLines(ref, innerNodes, nodeIndent, depth, opts, seen, out);
    out.push(line(`${mark}└─嵌套转发#${level}结束`));
    return out;
}

/** Render every node of one forward layer into `out`, recursing into nested
 *  cards. Split out of `expandNestedForward` so the recursion entry stays
 *  readable. */
async function appendNodeLines(
    ref: OneBotInstanceContext,
    nodes: ForwardNodePayload[],
    nodeIndent: string,
    depth: number,
    opts: FlattenOpts,
    seen: Set<string>,
    out: JsonArray,
): Promise<void> {
    for (const node of nodes) {
        const isGroup = node.messageType === 'group' || (node.groupId ?? 0) > 0;
        const sessionId = isGroup ? (node.groupId ?? 0) : node.userUin;
        const nick = (node.nickname ?? '').trim() || (node.userUin ? String(node.userUin) : '未知');
        let nodeSegments: JsonArray = [];

        try {
            nodeSegments = await elementsToOneBotSegments(
                ref.converterCtx,
                node.elements,
                isGroup,
                sessionId,
            );
        } catch {
            /* fall through with whatever we have */
        }

        out.push(line(`${nodeIndent}${nick}:`));

        for (const seg of nodeSegments) {
            const type = segType(seg);

            if (type === 'forward') {
                out.push(...(await expandNestedForward(ref, seg, depth + 1, opts, seen)));
                continue;
            }

            if (type === 'text') {
                const data = (seg as JsonObject).data as JsonObject | undefined;
                const raw = String(data?.text ?? '');

                for (const part of raw.replace(/\r\n/g, '\n').split('\n')) {
                    if (part) {
                        out.push(line(`${nodeIndent}  ${part}`));
                    }
                }

                continue;
            }

            if (isMediaSegment(seg)) {
                if (mediaAsPlaceholder(opts.mediaMode, depth + 1)) {
                    out.push(line(`${nodeIndent}  ${MEDIA_PLACEHOLDER[type] ?? ''}`));
                } else {
                    out.push(seg);
                }

                continue;
            }

            if (seg) {
                out.push(seg);
            }
        }
    }
}

/** Public entry point: flatten one layer's segments, expanding any nested
 *  forward card in place and applying the media policy. `depth` is the level
 *  the segments belong to (0 = the outermost layer the client asked for). */
export async function flattenForwardSegments(
    ref: OneBotInstanceContext,
    segments: JsonArray,
    depth: number,
    options?: FlattenForwardOptions,
): Promise<JsonArray> {
    const maxDepth = normalizeDepth(options?.maxDepth ?? 4);
    const mediaMode = (options?.mediaMode ?? 'all') as ForwardMediaMode;
    const opts: FlattenOpts = { maxDepth, mediaMode };
    const seen = options?.seen ?? new Set<string>();
    const out: JsonArray = [];

    for (const seg of segments) {
        const type = segType(seg);

        if (type === 'forward') {
            out.push(...(await expandNestedForward(ref, seg, depth, opts, seen)));
            continue;
        }

        if (isMediaSegment(seg) && mediaAsPlaceholder(mediaMode, depth)) {
            out.push(line(MEDIA_PLACEHOLDER[type] ?? ''));
            continue;
        }

        if (seg) {
            out.push(seg);
        }
    }

    return out;
}

/** Clamp a configured depth to the supported range. Non-numeric input falls
 *  back to 0 (collapsed), matching the historical switch semantics where an
 *  unset/invalid value meant "don't expand". */
export function normalizeDepth(raw: unknown): number {
    const value = Number(raw);

    if (!Number.isFinite(value) || value < 0) {
        return 0;
    }

    return Math.min(Math.trunc(value), 4);
}
