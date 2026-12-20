// The packet lives in public/connect/packet-record.mjs, beside the place
// record, so a page can check a packet in the browser with the same rules the
// connector applies on the server. This file keeps the server-side import path stable.
export * from '../../public/connect/packet-record.mjs';
