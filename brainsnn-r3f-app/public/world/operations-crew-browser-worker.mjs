import { runOperationsCrew, verifyOperationsCrewReceipt, validateOperationsCrewRequest } from './operations-crew.mjs';

// The caller owns the wall-clock deadline and terminates this worker on cancel.
// No network, project mutation, provider call or physical action occurs here.
const MAX_REQUEST_BYTES = 1024 * 1024, MAX_RECEIPT_BYTES = 4 * 1024 * 1024;
let received = false;
self.onmessage = async ({ data }) => {
  if (received) return;
  received = true;
  const id = data?.id;
  try {
    if (!Number.isSafeInteger(id) || !['run', 'verify'].includes(data.type)) throw Error('Unsupported Operations Crew worker request.');
    const maximum = data.type === 'verify' ? MAX_RECEIPT_BYTES : MAX_REQUEST_BYTES;
    if (typeof data.text !== 'string' || new TextEncoder().encode(data.text).length > maximum)
      throw Error(data.type === 'verify' ? 'Saved receipts are limited to 4 MiB.' : 'Requests are limited to 1 MiB.');
    const value = JSON.parse(data.text);
    let receipt, verification;
    if (data.type === 'run') {
      const request = validateOperationsCrewRequest(value);
      receipt = await runOperationsCrew(request);
      verification = verifyOperationsCrewReceipt(receipt, { request });
    } else {
      receipt = value;
      verification = verifyOperationsCrewReceipt(receipt);
    }
    self.postMessage({ id, ok: true, receipt, verification });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.message || error) });
  }
};
