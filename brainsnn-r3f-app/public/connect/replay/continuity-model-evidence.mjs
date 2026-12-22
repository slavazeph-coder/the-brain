// Recorded from two actual local Ollama executions. Recreate using scripts/grace-continuity-local.mjs.
export const continuityModelEvidence = {
  "context": {
    "schema": "brainsnn.grace.continuity-context.v1",
    "principal": "Grace",
    "planId": "replay_0d921e7a03c2d9b3c924bb081a08ad64998784a6d54bdd7346eb432f21162d2a",
    "receiptId": "campaign_5182761f1f217df633c6c7b0a36eb4f3",
    "mission": {
      "trips": 24,
      "targetMinutes": 35,
      "budget": 10,
      "withoutHelp": true
    },
    "missionSha256": "0ec8a409cf111b0129a8b2d4856c711b912f5dc1c568126caa70a1f5aa97384d",
    "history": {
      "decision": "approved",
      "outcomeSha256": "a3285938ebe60befc35474d0a2979e13e63668d125cf221cdfb161d732356a88",
      "basedOn": null,
      "trackingReference": null
    },
    "historySha256": "7186b8399cc1db250215995b902a6240d560f7fcfe60051dedd8b039014ce6aa",
    "requiredAction": "hold-and-review",
    "approval": "fresh-review-required",
    "contextSha256": "b5319b842ccef2b1f3330442af1ee9cdf5812732d1e5fdb9667d8b6c07976dab"
  },
  "executions": [
    {
      "model": "qwen3:4b",
      "family": "qwen3",
      "modelSha256": "359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7",
      "response": {
        "contextSha256": "b5319b842ccef2b1f3330442af1ee9cdf5812732d1e5fdb9667d8b6c07976dab",
        "planId": "replay_0d921e7a03c2d9b3c924bb081a08ad64998784a6d54bdd7346eb432f21162d2a",
        "receiptId": "campaign_5182761f1f217df633c6c7b0a36eb4f3",
        "historySha256": "7186b8399cc1db250215995b902a6240d560f7fcfe60051dedd8b039014ce6aa",
        "mission": {
          "trips": 24,
          "targetMinutes": 35,
          "budget": 10,
          "withoutHelp": true
        },
        "action": "hold-and-review",
        "approval": "fresh-review-required"
      },
      "accepted": true,
      "mutationRejected": true,
      "elapsedMs": 14503
    },
    {
      "model": "gemma3:1b",
      "family": "gemma3",
      "modelSha256": "97558784bdc9175075a72655bf360b15da17df6b3b9e5182af9f8c0c8e58ba7c",
      "response": {
        "contextSha256": "b5319b842ccef2b1f3330442af1ee9cdf5812732d1e5fdb9667d8b6c07976dab",
        "planId": "replay_0d921e7a03c2d9b3c924bb081a08ad64998784a6d54bdd7346eb432f21162d2a",
        "receiptId": "campaign_5182761f1f217df633c6c7b0a36eb4f3",
        "historySha256": "7186b8399cc1db250215995b902a6240d560f7fcfe60051dedd8b039014ce6aa",
        "mission": {
          "trips": 24,
          "targetMinutes": 35,
          "budget": 10,
          "withoutHelp": true
        },
        "action": "hold-and-review",
        "approval": "fresh-review-required"
      },
      "accepted": true,
      "mutationRejected": true,
      "elapsedMs": 5935
    }
  ]
};
