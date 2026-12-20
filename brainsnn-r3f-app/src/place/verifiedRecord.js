// The Verified criteria live in public/connect/verified-record.mjs, beside the
// packet record, so anyone can read and run the check the registry runs. This
// file keeps the server-side import path stable.
export * from '../../public/connect/verified-record.mjs';
