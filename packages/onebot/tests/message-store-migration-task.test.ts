import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { subscribeLogs } from '@snowluma/common/logger';
import type { DatabaseMigrationCallbacks } from '../src/manager';
import {
    createMessageStoreMigrationTask,
    type MessageStoreMigrationWorkerHandle,
} from '../src/message-store-migration-task';

function fakeWorker(): EventEmitter & MessageStoreMigrationWorkerHandle {
    const worker = new EventEmitter() as EventEmitter & MessageStoreMigrationWorkerHandle;
    worker.postMessage = vi.fn();
    worker.unref = vi.fn();
    return worker;
}

function callbacks(): DatabaseMigrationCallbacks {
    return {
        onReady: vi.fn(),
        onProgress: vi.fn(),
        onFailed: vi.fn(),
    };
}

describe('message-store migration task lifecycle', () => {
    it('records worker preparation through the parent logger with account context', () => {
        const worker = fakeWorker();
        const handlers = callbacks();
        const entries: Array<{ scope: string; uin?: number; message: string }> = [];
        const unsubscribe = subscribeLogs((entry) => entries.push(entry));
        const task = createMessageStoreMigrationTask('10001', () => worker);

        try {
            task.start(handlers);
            worker.emit('message', { kind: 'preparation', progress: { stage: 'started' } });
            worker.emit('message', {
                kind: 'preparation',
                progress: { stage: 'indexed', elapsedMs: 12.5 },
            });
            worker.emit('message', {
                kind: 'preparation',
                progress: { stage: 'counted', total: 3, elapsedMs: 2.1 },
            });
            expect(
                entries.map((entry) => ({
                    scope: entry.scope,
                    uin: entry.uin,
                    message: entry.message,
                })),
            ).toEqual([
                {
                    scope: 'OneBot.MessageMigration',
                    uin: 10001,
                    message: 'preparing message history migration',
                },
                {
                    scope: 'OneBot.MessageMigration',
                    uin: 10001,
                    message: 'message history migration preparation finished in 13ms',
                },
                {
                    scope: 'OneBot.MessageMigration',
                    uin: 10001,
                    message: 'message history migration: pending=3 checked in 2ms',
                },
            ]);
            expect(handlers.onProgress).not.toHaveBeenCalled();
            expect(handlers.onFailed).not.toHaveBeenCalled();
            task.cancel();
            worker.emit('message', { kind: 'preparation', progress: { stage: 'started' } });
            expect(entries).toHaveLength(3);
        } finally {
            unsubscribe();
        }
    });

    it('reports an exit before completion even when its code is zero', () => {
        const worker = fakeWorker();
        const handlers = callbacks();
        const task = createMessageStoreMigrationTask('10001', () => worker);

        task.start(handlers);
        worker.emit('exit', 0);

        expect(handlers.onFailed).toHaveBeenCalledOnce();
    });

    it('accepts a normal exit after completion', () => {
        const worker = fakeWorker();
        const handlers = callbacks();
        const task = createMessageStoreMigrationTask('10001', () => worker);

        task.start(handlers);
        worker.emit('message', {
            kind: 'progress',
            status: { phase: 'complete', processed: 8, total: 8 },
            elapsedMs: 25,
        });
        worker.emit('exit', 0);

        expect(handlers.onProgress).toHaveBeenCalledOnce();
        expect(handlers.onFailed).not.toHaveBeenCalled();
    });

    it('ignores worker exit after cancellation', () => {
        const worker = fakeWorker();
        const handlers = callbacks();
        const task = createMessageStoreMigrationTask('10001', () => worker);

        task.start(handlers);
        task.cancel();
        worker.emit('exit', 1);

        expect(worker.postMessage).toHaveBeenCalledWith('cancel');
        expect(worker.unref).toHaveBeenCalledOnce();
        expect(handlers.onFailed).not.toHaveBeenCalled();
    });
});

describe('message-store migration worker concurrency', () => {
    it('runs at most one migration worker at a time across accounts', async () => {
        const workers: Array<ReturnType<typeof fakeWorker>> = [];
        const make = () => {
            const worker = fakeWorker();
            workers.push(worker);
            return worker;
        };
        const first = createMessageStoreMigrationTask('10001', make);
        const second = createMessageStoreMigrationTask('10002', make);
        const firstHandlers = callbacks();
        const secondHandlers = callbacks();

        first.start(firstHandlers);
        second.start(secondHandlers);
        expect(workers).toHaveLength(1);

        workers[0].emit('message', {
            kind: 'progress',
            status: { phase: 'complete', processed: 0, total: 0 },
            elapsedMs: 1,
        });
        first.cancel();
        await new Promise((resolve) => setTimeout(resolve, 5));

        expect(workers).toHaveLength(2);
        expect(secondHandlers.onFailed).not.toHaveBeenCalled();
        second.cancel();
    });

    it('hands the slot to the next waiter when a queued task is cancelled', async () => {
        const workers: Array<ReturnType<typeof fakeWorker>> = [];
        const make = () => {
            const worker = fakeWorker();
            workers.push(worker);
            return worker;
        };
        const first = createMessageStoreMigrationTask('10001', make);
        const queued = createMessageStoreMigrationTask('10002', make);
        const third = createMessageStoreMigrationTask('10003', make);

        first.start(callbacks());
        queued.start(callbacks());
        third.start(callbacks());
        expect(workers).toHaveLength(1);

        queued.cancel();
        first.cancel();
        await new Promise((resolve) => setTimeout(resolve, 5));

        expect(workers).toHaveLength(2);
        third.cancel();
    });
});

describe('message-store migration worker creation failures', () => {
    it('reports a worker creation failure and frees the slot for the next account', () => {
        const failing = createMessageStoreMigrationTask('10001', () => {
            throw new Error('worker failed to start');
        });
        const failed = callbacks();

        failing.start(failed);
        expect(failed.onFailed).toHaveBeenCalledOnce();

        const worker = fakeWorker();
        const next = createMessageStoreMigrationTask('10002', () => worker);
        const nextHandlers = callbacks();
        next.start(nextHandlers);

        expect(nextHandlers.onFailed).not.toHaveBeenCalled();
        next.cancel();
    });

    it('falls back to the worker when the completeness probe rejects', async () => {
        const worker = fakeWorker();
        const createWorker = vi.fn(() => worker);
        const handlers = callbacks();
        const task = createMessageStoreMigrationTask('10001', createWorker, {
            isComplete: async () => {
                throw new Error('database is locked');
            },
        });

        task.start(handlers);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(createWorker).toHaveBeenCalledOnce();
        task.cancel();
    });
});

describe('message-store migration queue safety valve', () => {
    it('lets a long-waiting task start anyway instead of waiting forever', async () => {
        vi.useFakeTimers();

        try {
            const workers: Array<ReturnType<typeof fakeWorker>> = [];
            const make = () => {
                const worker = fakeWorker();
                workers.push(worker);
                return worker;
            };
            const first = createMessageStoreMigrationTask('10001', make);
            const waiting = createMessageStoreMigrationTask('10002', make);

            first.start(callbacks());
            waiting.start(callbacks());
            expect(workers).toHaveLength(1);

            await vi.advanceTimersByTimeAsync(60_000);
            expect(workers).toHaveLength(2);

            waiting.cancel();
            first.cancel();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('message-store migration fast path', () => {
    it('skips the worker entirely when the account is already migrated', async () => {
        const createWorker = vi.fn(() => fakeWorker());
        const handlers = callbacks();
        const task = createMessageStoreMigrationTask('10001', createWorker, {
            isComplete: async () => true,
        });

        task.start(handlers);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(createWorker).not.toHaveBeenCalled();
        expect(handlers.onReady).toHaveBeenCalledOnce();

        task.beginMigration();
        expect(handlers.onProgress).toHaveBeenCalledWith(
            { phase: 'complete', processed: 0, total: 0 },
            0,
        );
    });

    it('falls back to the worker when the database still needs migration', async () => {
        const worker = fakeWorker();
        const createWorker = vi.fn(() => worker);
        const handlers = callbacks();
        const task = createMessageStoreMigrationTask('10001', createWorker, {
            isComplete: async () => false,
        });

        task.start(handlers);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(createWorker).toHaveBeenCalledOnce();
        worker.emit('message', { kind: 'ready' });
        expect(handlers.onReady).toHaveBeenCalledOnce();
        task.cancel();
    });
});
