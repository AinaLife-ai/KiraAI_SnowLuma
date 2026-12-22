import { createRequire } from 'node:module';
import path from 'node:path';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import { createLogger } from '@snowluma/common/logger';
import type { DatabaseMigrationCallbacks, DatabaseMigrationTask } from './manager';
import type { MessageStoreMigrationStatus } from './message-store-migration';
import {
    MESSAGE_STORE_WORKER_KIND,
    type MessageStoreMigrationWorkerData,
    type MessageStoreMigrationWorkerMessage,
} from './message-store-migration-worker';

export interface MessageStoreMigrationWorkerHandle {
    on(event: 'message', listener: (message: MessageStoreMigrationWorkerMessage) => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    once(event: 'exit', listener: (code: number) => void): this;
    postMessage(message: 'start' | 'cancel'): void;
    unref(): void;
}

type CreateMigrationWorker = (
    filename: string,
    options: WorkerOptions,
) => MessageStoreMigrationWorkerHandle;

/**
 * 同一时刻最多只跑一个迁移 Worker。
 *
 * 每个 Worker 都会新建一个 V8 isolate（几十 MB 起）。多账号同时登录/重连时，
 * 每个账号都会在 prepareDatabase 里拉起自己的 Worker；几个 isolate 同时分配内存，
 * 低内存机器上会直接 V8 OOM（"MemoryChunk allocation failed during deserialization"）
 * 把整个进程带崩。迁移只是后台补数据，不需要并发，串行跑即可。
 */
const MAX_CONCURRENT_MIGRATION_WORKERS = 1;
/** 排队等这么久还没轮到就直接放行：避免一个卡死的迁移把其它账号永远挡在门外。 */
const MAX_MIGRATION_QUEUE_WAIT_MS = 60_000;
let activeMigrationWorkers = 0;
const waitingMigrationStarts: Array<() => void> = [];

function acquireMigrationWorkerSlot(run: () => void): void {
    if (activeMigrationWorkers < MAX_CONCURRENT_MIGRATION_WORKERS) {
        activeMigrationWorkers += 1;
        run();
        return;
    }

    let timer: NodeJS.Timeout | undefined;
    const waiter = (): void => {
        if (timer !== undefined) {
            clearTimeout(timer);
        }

        run();
    };

    timer = setTimeout(() => {
        const index = waitingMigrationStarts.indexOf(waiter);

        if (index < 0) {
            return;
        }

        waitingMigrationStarts.splice(index, 1);
        activeMigrationWorkers += 1;
        run();
    }, MAX_MIGRATION_QUEUE_WAIT_MS);
    timer.unref?.();

    waitingMigrationStarts.push(waiter);
}

function releaseMigrationWorkerSlot(): void {
    const next = waitingMigrationStarts.shift();

    if (next) {
        // 让出一轮事件循环：上一个 Worker 的 teardown 与下一个 isolate 的分配错开
        setTimeout(next, 0);
        return;
    }

    activeMigrationWorkers = Math.max(0, activeMigrationWorkers - 1);
}

export interface MessageStoreMigrationTaskOptions {
    /**
     * Optional fast path: resolve true when the account database is already fully
     * migrated. When it does, no Worker is created at all (onReady fires right away
     * and beginMigration reports completion).
     */
    isComplete?: (uin: string) => Promise<boolean>;
}

export function createMessageStoreMigrationTask(
    uin: string,
    createWorker: CreateMigrationWorker = (filename, options) => new Worker(filename, options),
    options: MessageStoreMigrationTaskOptions = {},
): DatabaseMigrationTask {
    const log = createLogger('OneBot.MessageMigration').child({ uin: Number(uin) });
    let worker: MessageStoreMigrationWorkerHandle | null = null;
    let cancelled = false;
    let finished = false;
    let failureReported = false;
    let slotHeld = false;
    let skipped = false;
    let startCallbacks: DatabaseMigrationCallbacks | null = null;

    const releaseSlot = (): void => {
        if (!slotHeld) {
            return;
        }

        slotHeld = false;
        releaseMigrationWorkerSlot();
    };

    const spawnWorker = (callbacks: DatabaseMigrationCallbacks): void => {
        const reportFailure = (error: Error): void => {
            if (cancelled || failureReported) {
                return;
            }

            failureReported = true;
            releaseSlot();
            callbacks.onFailed(error);
        };

        const data: MessageStoreMigrationWorkerData = {
            kind: MESSAGE_STORE_WORKER_KIND,
            dbPath: path.join('data', uin, 'messages.db'),
        };
        const entryPath = process.argv[1];
        const sourceEntry = /\.(?:cts|mts|ts|tsx)$/.test(entryPath);
        worker = createWorker(sourceEntry ? sourceWorkerBootstrap(entryPath) : entryPath, {
            workerData: data,
            eval: sourceEntry,
            execArgv: sourceEntry ? [] : process.execArgv,
        });
        worker.on('message', (message: MessageStoreMigrationWorkerMessage) => {
            if (cancelled) {
                return;
            }

            if (message.kind === 'ready') {
                callbacks.onReady();
            } else if (message.kind === 'preparation') {
                const progress = message.progress;

                if (progress.stage === 'started') {
                    log.info('preparing message history migration');
                } else if (progress.stage === 'indexed') {
                    log.info(
                        'message history migration preparation finished in %dms',
                        Math.round(progress.elapsedMs),
                    );
                } else {
                    log.info(
                        'message history migration: pending=%d checked in %dms',
                        progress.total,
                        Math.round(progress.elapsedMs),
                    );
                }
            } else if (message.kind === 'progress') {
                callbacks.onProgress(message.status, message.elapsedMs);

                if (message.status.phase === 'complete') {
                    finished = true;
                    releaseSlot();
                }
            } else {
                reportFailure(new Error(message.message));
            }
        });
        worker.once('error', reportFailure);
        worker.once('exit', (code) => {
            releaseSlot();

            if (!cancelled && !finished) {
                reportFailure(
                    new Error(
                        `database migration worker exited before completion with code ${code}`,
                    ),
                );
            }
        });
    };

    return {
        start(callbacks: DatabaseMigrationCallbacks): void {
            startCallbacks = callbacks;

            const begin = (): void => {
                acquireMigrationWorkerSlot(() => {
                    if (cancelled) {
                        // 排队期间已被取消：把槽位让给下一个
                        releaseMigrationWorkerSlot();
                        return;
                    }

                    slotHeld = true;

                    try {
                        spawnWorker(callbacks);
                    } catch (error) {
                        // 创建 Worker 失败（如内存不足）：和旧行为一样按迁移失败上报，并把槽位还回去
                        slotHeld = false;
                        releaseMigrationWorkerSlot();
                        callbacks.onFailed(
                            error instanceof Error ? error : new Error(String(error)),
                        );
                    }
                });
            };

            if (!options.isComplete) {
                begin();
                return;
            }

            const isComplete = options.isComplete;

            void (async () => {
                let complete = false;

                try {
                    complete = await isComplete(uin);
                } catch {
                    // 读状态失败：按「未迁移」处理，回落 Worker 路径
                    complete = false;
                }

                if (cancelled) {
                    return;
                }

                if (complete) {
                    skipped = true;
                    callbacks.onReady();
                    return;
                }

                begin();
            })();
        },
        beginMigration(): void {
            if (cancelled) {
                return;
            }

            if (skipped) {
                startCallbacks?.onProgress({ phase: 'complete', processed: 0, total: 0 }, 0);
                return;
            }

            worker?.postMessage('start');
        },
        cancel(): void {
            cancelled = true;
            worker?.postMessage('cancel');
            worker?.unref();
            releaseSlot();
        },
    };
}

function sourceWorkerBootstrap(entryPath: string): string {
    const require = createRequire(path.resolve(entryPath));
    return [
        `const { register } = require(${JSON.stringify(require.resolve('tsx/esm/api'))});`,
        'register();',
        `import(${JSON.stringify(path.resolve(entryPath))});`,
    ].join('\n');
}

export function estimateRemainingSeconds(
    status: MessageStoreMigrationStatus,
    recentRowsPerSecond: number | null,
): number | null {
    if (status.phase === 'complete') {
        return 0;
    }

    if (!recentRowsPerSecond || recentRowsPerSecond <= 0) {
        return null;
    }

    return Math.max(0, Math.ceil((status.total - status.processed) / recentRowsPerSecond));
}
