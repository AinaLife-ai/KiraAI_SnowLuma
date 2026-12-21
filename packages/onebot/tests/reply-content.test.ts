import { describe, expect, it } from 'vitest';
import type { GroupMessage, MessageElement, ReplyElement } from '@snowluma/protocol/events';
import { convertEvent, elementsToOneBotSegments, type ConverterContext } from '../src/event-converter';

const SELF_ID = 10001;
const GROUP_ID = 99999;
const PEER_UIN = 22222;

function bareCtx(overrides: Partial<ConverterContext> = {}): ConverterContext {
    return {
        selfId: SELF_ID,
        imageUrlResolver: null,
        mediaUrlResolver: null,
        messageIdResolver: null,
        mediaSegmentSink: null,
        ...overrides,
    };
}

function replyElement(replyElements?: MessageElement[]): ReplyElement {
    return {
        type: 'reply',
        replySeq: 7,
        replySenderUin: PEER_UIN,
        ...(replyElements === undefined ? {} : { replyElements }),
    } as ReplyElement;
}

async function replySegment(element: ReplyElement): Promise<Record<string, unknown>> {
    const segments = await elementsToOneBotSegments(
        bareCtx({ messageIdResolver: () => 12345 }),
        [element],
        true,
        GROUP_ID,
    );
    return segments[0] as unknown as Record<string, unknown>;
}

describe('reply segment content preview (KiraAI compatibility)', () => {
    it('omits `content` when the quoted body is unavailable', async () => {
        const seg = await replySegment(replyElement());
        expect(seg).toEqual({ type: 'reply', data: { id: '12345' } });
    });

    it('keeps short quoted text verbatim', async () => {
        const seg = await replySegment(
            replyElement([{ type: 'text', text: '早安呀' }]),
        );
        expect(seg).toEqual({ type: 'reply', data: { id: '12345', content: '早安呀' } });
    });

    it('truncates long quoted text to first 5 + …… + last 5 characters', async () => {
        const seg = await replySegment(
            replyElement([{ type: 'text', text: '0123456789ABC' }]),
        );
        expect((seg.data as Record<string, unknown>).content).toBe('01234……89ABC');
    });

    it('renders media and cards as bracketed placeholders, joined by a space', async () => {
        const withImage = await replySegment(
            replyElement([
                { type: 'text', text: '看' },
                { type: 'image', imageUrl: 'http://x/i.png' } as MessageElement,
            ]),
        );
        expect((withImage.data as Record<string, unknown>).content).toBe('看 [图片]');

        const withForward = await replySegment(
            replyElement([
                { type: 'text', text: '转' },
                { type: 'forward', resId: 'r' } as MessageElement,
            ]),
        );
        expect((withForward.data as Record<string, unknown>).content).toBe('转 [聊天记录]');

        const withFace = await replySegment(
            replyElement([{ type: 'face', faceId: 1 } as MessageElement]),
        );
        expect((withFace.data as Record<string, unknown>).content).toBe('[表情]');
    });

    it('collapses repeated whitespace in the preview', async () => {
        const seg = await replySegment(
            replyElement([{ type: 'text', text: 'a   b\n\tc' }]),
        );
        expect((seg.data as Record<string, unknown>).content).toBe('a b c');
    });

    it('reaches received group messages through convertEvent', async () => {
        const event: GroupMessage = {
            kind: 'group_message',
            time: 1700000000,
            selfUin: SELF_ID,
            groupId: GROUP_ID,
            groupName: 'G',
            senderUin: PEER_UIN,
            senderNick: 'peer',
            senderCard: '',
            senderRole: 'member',
            msgSeq: 1,
            msgId: 1,
            elements: [replyElement([{ type: 'text', text: '被引用' }]), { type: 'text', text: '回复' }],
        };
        const json = await convertEvent(bareCtx(), event);
        const message = json.message as Array<{ type: string; data: Record<string, unknown> }>;
        expect(message[0]).toMatchObject({ type: 'reply', data: { content: '被引用' } });
    });
});
