import {
  acceptPairing,
  beginPairing,
  parseInventory,
  sessionValid,
  sameContext,
  type Context,
  type Pending,
  type Session,
  type Inventory,
} from "../../protocol/bridge.ts";

export interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}
export const STATE_KEY = "workspaceState";
export type State = { context: Context; session: Session; inventory: Inventory | null };

// Only a host transport authenticated by Root may call these methods.
export class HostBridge {
  private pending: Pending | null = null;
  private context: Context | null = null;
  private storage: StorageArea;
  private queue: Promise<void> = Promise.resolve();
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  constructor(storage: StorageArea) {
    this.storage = storage;
  }
  begin(context: Context, now = Date.now()): Promise<string> {
    return this.serial(() => this.beginInternal(context, now));
  }
  private async beginInternal(context: Context, now: number): Promise<string> {
    const pending = beginPairing(context, now);
    this.context = pending.context;
    this.pending = pending;
    await this.storage.remove(STATE_KEY);
    return pending.nonce;
  }
  accept(
    response: Parameters<typeof acceptPairing>[1],
    senderOrigin: string,
    now = Date.now(),
  ): Promise<boolean> {
    return this.serial(() => this.acceptInternal(response, senderOrigin, now));
  }
  private async acceptInternal(
    response: Parameters<typeof acceptPairing>[1],
    senderOrigin: string,
    now: number,
  ): Promise<boolean> {
    const pending = this.pending;
    this.pending = null;
    if (!pending || !this.context) return false;
    const session = acceptPairing(pending, response, senderOrigin, this.context, now);
    if (!session) return false;
    await this.storage.set({ [STATE_KEY]: { context: this.context, session, inventory: null } });
    return true;
  }
  pushInventory(raw: unknown, context: Context, now = Date.now()): Promise<boolean> {
    return this.serial(() => this.pushInventoryInternal(raw, context, now));
  }
  private async pushInventoryInternal(
    raw: unknown,
    context: Context,
    now: number,
  ): Promise<boolean> {
    if (!this.context || !sameContext(this.context, context)) return false;
    const state = (await this.storage.get(STATE_KEY))[STATE_KEY] as State | undefined;
    const inventory = parseInventory(raw, context);
    if (!state || !sessionValid(state.session, context, now) || !inventory) return false;
    await this.storage.set({ [STATE_KEY]: { context, session: state.session, inventory } });
    return true;
  }
  authorized(context: Context, now = Date.now()): Promise<boolean> {
    return this.serial(async () => {
      if (!this.context || !sameContext(this.context, context)) return false;
      const state = (await this.storage.get(STATE_KEY))[STATE_KEY] as State | undefined;
      return (
        !!state && sameContext(state.context, context) && sessionValid(state.session, context, now)
      );
    });
  }
  revoke(): Promise<void> {
    return this.serial(async () => {
      this.pending = null;
      this.context = null;
      await this.storage.remove(STATE_KEY);
    });
  }
}
