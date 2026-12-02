# buildingSMART BCF 2.1 schema fixtures

The three XSD files in this directory are unchanged copies from
[buildingSMART International's BCF-XML v2.1 release](https://github.com/buildingSMART/BCF-XML/tree/v2.1/Schemas),
commit `a0fbab777706b5ac282105f724979e1f8e271e51`, retrieved 2026-12-02.
They support offline validation of the actual exported BCF archive in
`tests/world/test_trade_coordination_interchange.py`.

Copyright buildingSMART International Ltd. BCF is licensed under the
[Creative Commons Attribution-NoDerivatives 4.0 International License](https://creativecommons.org/licenses/by-nd/4.0/),
as stated on the [official BCF standard page](https://technical.buildingsmart.org/standards/bcf/).
The upstream [license notice](https://github.com/buildingSMART/BCF-XML/blob/release_3_0/LICENSE)
is also reproduced in `LICENSE`. The v2.1 tag itself predates that license file.
These unchanged validation fixtures are not a buildingSMART endorsement of BrainSNN.

| File | SHA-256 |
| --- | --- |
| `markup.xsd` | `15e9af22065870d93ad45431147748adc5b32ef830d6dfe7b4eb10cf5e6c4441` |
| `version.xsd` | `bb1d108e349423fef4a69ecc1648797e7e73a18ee994bcdf98f978a6a3adf899` |
| `visinfo.xsd` | `c46100eeab8211ecd62b888fdb41d1c0c47b74fa210e35da18259ddf6156e7b9` |

Canonical raw source pattern:
`https://raw.githubusercontent.com/buildingSMART/BCF-XML/v2.1/Schemas/<filename>`.
