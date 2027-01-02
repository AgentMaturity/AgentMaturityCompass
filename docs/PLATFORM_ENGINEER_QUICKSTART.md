# Try AMC for a team

Use a new folder and made-up data. [Install the source build](INSTALL.md#option-b-from-github-development).
Check [platform support](COMPATIBILITY_MATRIX.md) and [deployment requirements](DEPLOYMENT.md) before choosing a host.

## Test one folder

1. Run `amc doctor`. Check any failed item before continuing.
2. Type `amc up`. Keep the private link on this computer. Type `amc status` to see the addresses.
3. Run `amc chat --provider stub --tools none`. Ask a question. The answer repeats your words. Type `/exit`.
4. Run `amc session check`. Before you confirm the key with `amc trust pin-monitor`, [check the recorder fingerprint](GETTING_STARTED.md#pin-your-monitor-key-once-per-workspace) against a trusted copy.
5. Run `amc doctor --strict --json` in the project folder. Check the exit code and each failed item.
6. Run `amc down` where you started it.

## Before a team uses AMC

Decide who can change rules, approve requests and recover keys. Check [the security guide](SECURITY.md).
Test one real job in a separate folder. Check which actions AMC observes and which the agent only reports.
A successful local test does not establish how another host will handle sign-in, network access or storage.
