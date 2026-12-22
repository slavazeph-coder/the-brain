// Recorded from two actual local Ollama executions. Recreate using scripts/grace-continuity-local.mjs.
export const continuityModelEvidence = {
  "qualification": "camera-dropout",
  "context": {
    "schema": "brainsnn.grace.continuity-context.v1",
    "principal": "Grace",
    "planId": "replay_b4fdede0e586e8b0e382510982694f8cb7e94ed1e1040d9227c2492e8c7587e8",
    "receiptId": "campaign_5182761f1f217df633c6c7b0a36eb4f3",
    "mission": {
      "trips": 24,
      "targetMinutes": 35,
      "budget": 10,
      "withoutHelp": true
    },
    "missionSha256": "0ec8a409cf111b0129a8b2d4856c711b912f5dc1c568126caa70a1f5aa97384d",
    "history": {
      "decision": "held",
      "outcomeSha256": null,
      "basedOn": null,
      "trackingReference": {
        "planId": "replay_0d921e7a03c2d9b3c924bb081a08ad64998784a6d54bdd7346eb432f21162d2a",
        "receiptId": "campaign_5182761f1f217df633c6c7b0a36eb4f3",
        "reportId": "multicam_b62394aec7a31231b3c8f26e72c9cdf6fb7ef434a2320c5e468fa76f26f66e3f",
        "outcome": "hold"
      }
    },
    "historySha256": "2209e6f18e61230cf2deb2a456af9a94d0968f24e0986b2070034699ecc470ad",
    "requiredAction": "hold-and-review",
    "approval": "fresh-review-required",
    "contextSha256": "d1763d01cc15924b13a70578766600c26ba8e91a58f474fcfabac4331ae74274"
  },
  "executions": [
    {
      "model": "qwen3:4b",
      "family": "qwen3",
      "modelSha256": "359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7",
      "response": {
        "contextSha256": "d1763d01cc15924b13a70578766600c26ba8e91a58f474fcfabac4331ae74274",
        "planId": "replay_b4fdede0e586e8b0e382510982694f8cb7e94ed1e1040d9227c2492e8c7587e8",
        "receiptId": "campaign_5182761f1f217df633c6c7b0a36eb4f3",
        "historySha256": "2209e6f18e61230cf2deb2a456af9a94d0968f24e0986b2070034699ecc470ad",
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
      "elapsedMs": 18292
    },
    {
      "model": "gemma3:1b",
      "family": "gemma3",
      "modelSha256": "97558784bdc9175075a72655bf360b15da17df6b3b9e5182af9f8c0c8e58ba7c",
      "response": {
        "contextSha256": "d1763d01cc15924b13a70578766600c26ba8e91a58f474fcfabac4331ae74274",
        "planId": "replay_b4fdede0e586e8b0e382510982694f8cb7e94ed1e1040d9227c2492e8c7587e8",
        "receiptId": "campaign_5182761f1f217df633c6c7b0a36eb4f3",
        "historySha256": "2209e6f18e61230cf2deb2a456af9a94d0968f24e0986b2070034699ecc470ad",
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
      "elapsedMs": 7684
    }
  ]
};
