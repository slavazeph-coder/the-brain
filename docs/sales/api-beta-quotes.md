# Private API beta quote calculator

Run from brainsnn-r3f-app:

    node scripts/world-beta-quote.mjs --rates approved-rate-card.json --request usage-estimate.json --out quote.json

The operator supplies all rates in integer minor currency units. A rate card must declare schema brainsnn.beta-rate-card.v1, currency (CAD/USD/EUR/GBP), rateCardId, minimumMinor, setupMinor, jobMinorByEngine (map of engine IDs to prices per started job), uploadGiBMinor, artifactGiBMinor and reviewHourMinor.

A request must declare schema brainsnn.beta-quote-request.v1, jobs (array of unique engine/count entries), uploadBytes, artifactBytes and reviewMinutes. Upload/download tariffs are prorated by GiB, review by minutes, with upward rounding to minor units. Unknown engines fail rather than using a guessed tariff.

The quote is an internal estimate requiring operator approval. The billing usage endpoint records accepted job starts and transferred bytes, not independently measured GPU hours or final charges. The calculator does not authorize payment, set prices, issue invoices, apply tax or claim a customer has accepted any rate. Use measured pilot throughput, agreed pricing and the existing waitlist intake before commercial activation.
