import {
  NATIVE_STORAGE_LIST_LIMIT,
  NATIVE_STORAGE_MAX_VALUE_BYTES,
  NATIVE_STORAGE_QUOTA_BYTES,
} from "@t3tools/contracts/nativeBridge";

import { BridgeError } from "./protocol";

type Param = string | number;
export interface StorageDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: Param[]): Promise<unknown>;
  getFirstAsync<T>(sql: string, ...params: Param[]): Promise<T | null>;
  getAllAsync<T>(sql: string, ...params: Param[]): Promise<T[]>;
  withExclusiveTransactionAsync(
    run: (transaction: StorageDatabase) => Promise<void>,
  ): Promise<void>;
}

export interface HostedStorageScope {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<{ keys: string[]; truncated: boolean }>;
}

/** One namespace per exact app mount, so an app never sees another app's keys. */
export function storageNamespace(baseUrl: string): string {
  const url = new URL(baseUrl);
  return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

async function migrate(database: StorageDatabase): Promise<StorageDatabase> {
  await database.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS hosted_app_storage (
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (namespace, key)
    ) WITHOUT ROWID;
  `);
  return database;
}

/** Durable app-scoped key-value storage in native SQLite, outside WKWebView's evictable data. */
export function createHostedStorage(open: () => Promise<StorageDatabase>) {
  let opened: Promise<StorageDatabase> | undefined;
  const database = () => {
    opened ??= open()
      .then(migrate)
      .catch((error: unknown) => {
        opened = undefined;
        throw error;
      });
    return opened;
  };
  return {
    scope(baseUrl: string): HostedStorageScope {
      const namespace = storageNamespace(baseUrl);
      return {
        async get(key) {
          const row = await (
            await database()
          ).getFirstAsync<{ value: string }>(
            "SELECT value FROM hosted_app_storage WHERE namespace = ? AND key = ?",
            namespace,
            key,
          );
          return row?.value ?? null;
        },
        async set(key, value) {
          const valueBytes = utf8Bytes(value);
          if (valueBytes > NATIVE_STORAGE_MAX_VALUE_BYTES)
            throw new BridgeError(
              "VALUE_TOO_LARGE",
              `A stored value can be at most ${NATIVE_STORAGE_MAX_VALUE_BYTES} bytes.`,
            );
          const bytes = valueBytes + utf8Bytes(key);
          await (
            await database()
          ).withExclusiveTransactionAsync(async (transaction) => {
            const others = await transaction.getFirstAsync<{ total: number }>(
              "SELECT COALESCE(SUM(bytes), 0) AS total FROM hosted_app_storage WHERE namespace = ? AND key != ?",
              namespace,
              key,
            );
            if ((others?.total ?? 0) + bytes > NATIVE_STORAGE_QUOTA_BYTES)
              throw new BridgeError(
                "QUOTA_EXCEEDED",
                "This app's storage is full. Delete some keys first.",
              );
            await transaction.runAsync(
              `INSERT INTO hosted_app_storage (namespace, key, value, bytes, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (namespace, key) DO UPDATE SET
                 value = excluded.value, bytes = excluded.bytes, updated_at = excluded.updated_at`,
              namespace,
              key,
              value,
              bytes,
              Date.now(),
            );
          });
        },
        async delete(key) {
          await (
            await database()
          ).runAsync(
            "DELETE FROM hosted_app_storage WHERE namespace = ? AND key = ?",
            namespace,
            key,
          );
        },
        async list(prefix) {
          const rows = await (
            await database()
          ).getAllAsync<{ key: string }>(
            // substr counts code points, so the length is measured the same way.
            `SELECT key FROM hosted_app_storage WHERE namespace = ? AND substr(key, 1, ?) = ?
             ORDER BY key LIMIT ?`,
            namespace,
            [...prefix].length,
            prefix,
            NATIVE_STORAGE_LIST_LIMIT + 1,
          );
          return {
            keys: rows.slice(0, NATIVE_STORAGE_LIST_LIMIT).map((row) => row.key),
            truncated: rows.length > NATIVE_STORAGE_LIST_LIMIT,
          };
        },
      };
    },
  };
}

export const hostedStorage = createHostedStorage(async () => {
  const SQLite = await import("expo-sqlite");
  return (await SQLite.openDatabaseAsync("hosted-app-storage.db")) as unknown as StorageDatabase;
});
