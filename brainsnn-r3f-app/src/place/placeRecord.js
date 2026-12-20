// The place record lives in public/connect/place-record.mjs so the page that
// records a building runs the same validator in the browser that the connector
// runs on the server. This file keeps the server-side import path stable.
export * from '../../public/connect/place-record.mjs';
