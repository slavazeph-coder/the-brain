// What the XIO Connect privacy page promises about time, in one place, so the
// page and what keeps the promise cannot drift.
//
// usageDays is kept by code: placeConnectorStore.js deletes older daily counts,
// and connectPages.test.js checks the two agree.
//
// logDays and backupDays are kept by the host, so no test here can check them.
// They were read from the production project on 2026-12-22: Railway keeps this
// plan's request and server logs for 30 days, and each daily database backup
// for 6. Changing the Railway plan or the backup schedule changes both, and
// then this file and the page must change too.
export const CONNECTOR_RETENTION = Object.freeze({
  effective: '2026-12-22',
  usageDays: 400,
  logDays: 30,
  backupDays: 6,
});
