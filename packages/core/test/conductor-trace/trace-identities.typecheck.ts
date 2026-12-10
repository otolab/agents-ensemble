import { IdentityMap, attemptId, itemId, batchId, holdRefId, holdRefNat } from './trace-identities.js';

// Compiled with tsc, not executed: each boundary accepts only its own kind.
function checkKinds(ids: IdentityMap): void {
  ids.attempt(attemptId('a'));
  ids.item(itemId('i'));
  ids.batch(batchId('b'));
  holdRefNat(holdRefId(0));
  // @ts-expect-error item identity is not an attempt
  ids.attempt(itemId('i'));
  // @ts-expect-error batch identity is not an item
  ids.item(batchId('b'));
  // @ts-expect-error attempt identity is not a batch
  ids.batch(attemptId('a'));
  // @ts-expect-error raw numbers are not validated hold references
  holdRefNat(0);
}
void checkKinds;
