import { describe, expect, it, vi } from 'vitest';
import type { ForwardNodePayload } from '@snowluma/protocol/events';
import type { OneBotInstanceContext } from '../src/instance-context';
import type { JsonObject } from '../src/types';
import { getForwardMessage } from '../src/modules/message-actions';

const time = 1700000000;

const INNER: ForwardNodePayload[] = [
    {
        userUin: 30003,
        nickname: 'inside-user',
        time,
        groupId: 40004,
        messageType: 'group',
        elements: [{ type: 'text', text: 'inside text' }],
    },
];

const OUTER: ForwardNodePayload[] = [
    {
        userUin: 20002,
        nickname: 'outer-user',
        time,
        groupId: 40004,
        messageType: 'group',
        elements: [
            { type: 'text', text: 'outer text' },
            { type: 'forward', resId: 'inner-res' },
        ],
    },
];

function makeCtx(flattenNestedForward?: boolean): OneBotInstanceContext {
    return {
        uin: '10001',
        selfId: 10001,
        bridge: {
            identity: { nickname: 'SnowLuma' },
            apis: {
                forward: {
                    fetch: vi.fn(async (id: string) => (id === 'outer-res' ? OUTER : INNER)),
                    upload: vi.fn(),
                },
            },
        },
        messageStore: { findEvent: () => null, findMedia: () => null, storeEvent: vi.fn() },
        converterCtx: {
            selfId: 10001,
            imageUrlResolver: null,
            mediaUrlResolver: null,
            messageIdResolver: null,
            mediaSegmentSink: null,
        },
        cacheMessageMeta: vi.fn(),
        mediaStore: {},
        musicSignUrl: '',
        ...(flattenNestedForward === undefined ? {} : { flattenNestedForward }),
    } as unknown as OneBotInstanceContext;
}

function nestedForwardSegment(message: JsonObject[]): JsonObject | undefined {
    return message.find((seg) => seg.type === 'forward');
}

describe('flattenNestedForward global setting in get_forward_msg', () => {
    it('keeps the structured nested `forward` segment when off (default)', async () => {
        const [node] = await getForwardMessage(makeCtx(false), 'outer-res');
        const message = node!.message as JsonObject[];
        expect(nestedForwardSegment(message)).toEqual({
            type: 'forward',
            data: { id: 'inner-res' },
        });
        expect(message.some((seg) => String(seg.data?.text ?? '').includes('嵌套转发'))).toBe(false);
    });

    it('defaults to off when the context flag is unset', async () => {
        const [node] = await getForwardMessage(makeCtx(), 'outer-res');
        expect(nestedForwardSegment(node!.message as JsonObject[])).toBeTruthy();
    });

    it('expands the nested card into indented text lines when on', async () => {
        const [node] = await getForwardMessage(makeCtx(true), 'outer-res');
        const message = node!.message as JsonObject[];
        expect(nestedForwardSegment(message)).toBeUndefined();
        const texts = message
            .filter((seg) => seg.type === 'text')
            .map((seg) => String((seg.data as JsonObject).text ?? ''));
        expect(texts).toEqual([
            'outer text',
            '┌─嵌套转发#1',
            '  inside-user:',
            '    inside text',
            '└─嵌套转发#1结束',
        ]);
    });
});
