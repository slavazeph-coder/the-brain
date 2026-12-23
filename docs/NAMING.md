# Naming: one product, Grace

Decided on 23 December 2026: always one product facing the public, so nobody has to work out which one they are looking
at. That product is **Grace**, on every XIO site. **BrainSNN** is the name of this site and of the software behind her.

## The rule

| Name | Where it is used |
| --- | --- |
| **Grace** | The product: what a customer talks to and pays for. |
| **Grace by XIO** | Where the maker matters: a logo, the end of a page title, the connector's name in Claude or ChatGPT. |
| **XIO** | The company, in a sentence. **XIO AI Solutions** in legal text. |
| **BrainSNN** | This site, and the scan and simulation engine. Never offered as a second product beside Grace. |

One line says how the two fit together. It is on the front page and in the footer of every page that has one:

> **BrainSNN is the scan and simulation engine behind [Grace](https://www.xioai.co/), XIO’s AI teammate.**

It lives in `brainsnn-r3f-app/src/lib/oneProduct.js`. The headline stays as the [north star](north-star.md) has it.

## What to write instead

| Do not show a visitor | Write |
| --- | --- |
| XIO Connect | "Grace" for the product. "The building record" or "the connector" for what they do. |
| BrainSNN Replay | "the hotel with Grace", "the simulation" |
| XIO Verified | "verified record" |
| XIO Vision | "the scan" |
| Grace Omni | "Grace" |
| CRUMB | "handoff file" |

Tools inside the Workspace, such as World Builder, Walk and Site Rehearsal, keep their names. They say what they do, and
nobody buys them on their own.

## Two things to keep true

- **A limit belongs to the part that has it.** "The connector cannot dispatch, unlock, buy or message" is true. "Grace
  cannot" is not: on xioai.co she drafts work and a person approves it.
- **Do not say Grace answers from these building records.** Today ChatGPT and Claude read them, through the connector.

## Where an old name stays, on purpose

- **Once each, for people who already know it:** the [privacy page](https://www.brainsnn.com/connect/privacy/) and
  [llms.txt](https://www.brainsnn.com/llms.txt) say that the connector was called XIO Connect.
- **What nobody reads:** the connector's code name (`xio-connect`), environment variables, addresses, analytics events, log
  lines, file formats and code comments. Renaming them would break saved connections and records.
- **Engineering notes in `docs/` and `.ai-memory/`** keep the names they were written with.

`brainsnn-r3f-app/src/lib/oneProduct.test.js` reads every page, its scripts and what the connector tells an assistant. It
fails on a second product name, says what to write instead, and lists each exception.
