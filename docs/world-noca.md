# Grace and NVIDIA NOCA · Maple Court draft

Grace can preview five fields from the same fictional Maple Court record that backs the demo `get_claim_packet` tool. A local operator can then use NVIDIA NOCA Lite to type those fields into an isolated practice page and compare its readback with the source. No public route, MCP action or model can start this run.

## Preview locally

From the repository root, run the following with Node.js.

```sh
node scripts/world-noca/run.mjs
```

The default and `--dry-run` validate the bundled example, print its fields and a SHA-256 approval digest, and stop. They run no NOCA commands, make no network or model calls and require no credentials. The local stdio MCP tool `brain_maple_draft` takes no arguments and returns the five fictional fields and review state. It omits the approval digest and execution target. Its source is `prepareMapleDraft()` in [maple-draft.mjs](../brainsnn-r3f-app/mcp-server/maple-draft.mjs). It accepts no records, URLs or commands.

The draft preserves the fictional record's provenance. The 3B size retains its recorded method and tolerance, the ceiling area remains a photo estimate, the 4B dimensions stay unknown, and the estimator review stays open. A matching readback verifies text entry only. It never verifies a physical measurement or authorizes work.

## Optional operator run

Use a disposable VM registered with NOCA, with a fresh browser profile, no client files, account sessions or hardware connections, and external browsing blocked. Restrict network access to the required controller connection and local fixture. Keep the VM and Lite sandbox exclusive to this run. The command line records operator consent but cannot attest VM isolation or check the host behind a sandbox name. Infrastructure and provisioning may have their own costs.

1. Inside that VM, serve **only** the bundled [fixture directory](../scripts/world-noca/fixture/). From the repository root in the VM, run the command below. The browser must start with only blank tabs.

   ```sh
   python3 -m http.server 8736 --bind 127.0.0.1 --directory scripts/world-noca/fixture
   ```

2. On the operator machine, follow the [NVIDIA managed setup](https://docs.nvidia.com/noca/docs/docs/managed) for a native Lite sandbox. If creating a new one, replace `isolated-demo-vm` with the registered name of the isolated VM. Verify the link and browser tools before continuing.

   ```sh
   noca sandbox create --lite --name brainsnn-draft
   noca sandbox link brainsnn-draft isolated-demo-vm
   noca sandbox tools brainsnn-draft
   ```

3. Review the preview fields, sandbox and URL. To approve one invocation, manually replace `REVIEWED_DIGEST` with the displayed `approvalDigest`. The digest binds the exact plan. It is reusable for an unchanged plan and provides no authentication.

   ```sh
   node scripts/world-noca/run.mjs --isolated-vm --approve REVIEWED_DIGEST
   ```

The runner starts a fresh Lite session without force. It uses only browser POST routes for session initiation, state, navigation to the fixed loopback page, page content, indexed text input and cleanup. The page has no submit action. Its script computes a SHA-256 digest from the ordered pairs of placeholder and actual field value. The runner checks the empty form, refreshes the target and index before each write, then compares the completed digest. It closes the browser session and checks Lite termination before printing a successful receipt.

Any unexpected tab, changed target, ambiguous field or mismatched readback stops the run. A timeout can leave a partial draft or active session. Inspect the VM and `noca task session status brainsnn-draft` before retrying. The runner never retries a write. NOCA can retain session records, request data and logs. Stop the fixture server and discard the VM after inspection.

## Compatibility and verification

The adapter follows NVIDIA's [Lite CLI protocol](https://github.com/NVIDIA/NOCA/blob/ccf20b80fa8633a611d3690a40a612aca763dc09/docs/cli-protocol-spec.md) and [browser controller](https://docs.nvidia.com/noca/docs/how-it-works/controllers/browser). A version that omits indexed input placeholders or the visible receipt from its DOM representation will fail the check. A real NOCA VM run is still needed to validate this integration end to end.

```sh
node --test tests/world/noca.test.mjs
NOCA_TEST_CHROMIUM=/path/to/chromium node --test tests/world/noca.test.mjs
```

The first command tests the dry run, CLI contract and failure paths using an in-memory controller double. The second also exercises the real form through Playwright with local request interception and no NOCA service.
