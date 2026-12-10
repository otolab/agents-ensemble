/** Fixture-local identity correspondence. These brands describe roles, not runtime freshness. */
declare const identityKind: unique symbol;
export type AttemptId = string & { readonly [identityKind]: 'attempt' };
export type ItemId = string & { readonly [identityKind]: 'item' };
export type BatchId = string & { readonly [identityKind]: 'batch' };
export type HoldRef = number & { readonly [identityKind]: 'hold-reference' };

function validString(value: string): string {
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) {
    throw new Error('fixture ID must be well-formed UTF-16');
  }
  return value;
}
export const attemptId = (value: string): AttemptId => validString(value) as AttemptId;
export const itemId = (value: string): ItemId => validString(value) as ItemId;
export const batchId = (value: string): BatchId => validString(value) as BatchId;
export function holdRefId(value: number): HoldRef {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid hold reference');
  return value as HoldRef;
}

/** A single table is shared by kinds; roles are erased only when returning model Nat. */
export class IdentityMap {
  constructor(private readonly ids: Readonly<Record<string, number>>) {}
  private lookup(key: string): number {
    if (!Object.hasOwn(this.ids, key)) throw new Error(`missing fixture ID mapping for ${key}`);
    const value = this.ids[key]!;
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid fixture ID mapping');
    return value;
  }
  attempt(id: AttemptId): number { return this.lookup(id); }
  item(id: ItemId): number { return this.lookup(id); }
  batch(id: BatchId): number { return this.lookup(id); }
}
/** Erase a validated reference only at the Nat model boundary. */
export const holdRefNat = (id: HoldRef): number => id;

/** Validate only identity-bearing input fields; opaque payloads and queue items are not ID domains. */
export function validateInputIdentityStrings(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const node = value as Record<string, unknown>;
  for (const key of ['id', 'attemptId', 'expectedAttemptId', 'attentionAttemptId', 'sendStartedAttemptId', 'batchId']) {
    if (typeof node[key] === 'string') validString(node[key]);
  }
  for (const key of ['itemIds', 'discardedItemIds']) {
    if (Array.isArray(node[key])) for (const id of node[key]) if (typeof id === 'string') validString(id);
  }
  for (const key of ['durableInbox', 'lease', 'item', 'sendAttempt', 'pendingDiscard']) {
    validateInputIdentityStrings(node[key]);
  }
  for (const key of ['pendingItems', 'pendingAcceptances', 'batches', 'stopGates', 'deliveryUnknownBatches', 'sizeBlockedBatches']) {
    if (Array.isArray(node[key])) for (const child of node[key]) validateInputIdentityStrings(child);
  }
}

/** Called once per fixture before either reducer is replayed. */
export function validateIdentityTable(ids: Readonly<Record<string, unknown>>): void {
  for (const key of Object.keys(ids)) validString(key);
  const values = Object.values(ids);
  if (values.some(v => !Number.isSafeInteger(v) || (v as number) < 0) || new Set(values).size !== values.length) {
    throw new Error('ID mapping must be injective natural numbers');
  }
}
