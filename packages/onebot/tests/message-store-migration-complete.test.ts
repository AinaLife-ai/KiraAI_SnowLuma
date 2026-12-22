import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateLegacyMedia } from '../src/media-store-migration';
import {
    isMessageStoreMigrationComplete,
    MessageStoreMigrator,
    prepareMessageStoreDatabase,
} from '../src/message-store-migration';

describe('isMessageStoreMigrationComplete', () => {
    const directories: string[] = [];

    const tempDb = (): string => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snowluma-migration-complete-'));
        directories.push(directory);
        return path.join(directory, 'messages.db');
    };

    afterEach(() => {
        for (const directory of directories.splice(0)) {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('is false when the database does not exist yet', async () => {
        expect(await isMessageStoreMigrationComplete(tempDb())).toBe(false);
    });

    it('is false before the migration state is complete', async () => {
        const dbPath = tempDb();
        await prepareMessageStoreDatabase(dbPath);
        expect(await isMessageStoreMigrationComplete(dbPath)).toBe(false);
    });

    it('is true once message classification and legacy media migration both finished', async () => {
        const dbPath = tempDb();
        await prepareMessageStoreDatabase(dbPath);
        await migrateLegacyMedia(dbPath);
        const migrator = new MessageStoreMigrator(dbPath);
        await migrator.getStatus();
        await migrator.runBatch(200);
        await migrator.close();

        expect(await isMessageStoreMigrationComplete(dbPath)).toBe(true);
    });
});
