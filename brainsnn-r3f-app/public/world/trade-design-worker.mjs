/** Terminable local planning and receipt replay. No provider calls or model
 * changes happen here; the UI explicitly reviews and accepts returned drafts.
 */
import {localTradeDesign, validateTradeRun} from './trade-design.mjs';

self.onmessage = async event => {
  const request = event.data;
  const id = request?.id ?? null;
  try {
    if (!request || typeof request !== 'object' || Array.isArray(request)
        || !['local', 'validate'].includes(request.task)
        || !(Number.isSafeInteger(id) && id >= 0 || typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(id)))
      throw Error('Use a supported local design worker request.');
    const allowed = request.task === 'local' ? ['id', 'task', 'input'] : ['id', 'task', 'input', 'report'];
    if (Object.keys(request).length !== allowed.length || allowed.some(key => !Object.hasOwn(request, key)))
      throw Error('Use the exact local design worker fields.');
    const candidate = request.task === 'local' ? await localTradeDesign(request.input) : request.report;
    const report = await validateTradeRun(request.input, candidate);
    self.postMessage({id, report});
  } catch (error) {
    self.postMessage({id, error: String(error?.message || 'The local design task could not be completed.').slice(0, 500)});
  }
};
