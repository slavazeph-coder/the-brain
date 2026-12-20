// What the XIO Connect privacy page promises, in one place, so the page and
// the code that keeps the promise cannot drift: placeConnectorStore.js
// deletes daily usage counts older than usageDays, and connectPages.test.js
// checks the two agree.
export const CONNECTOR_RETENTION = Object.freeze({
  effective: '2026-12-20',
  usageDays: 400,
});
