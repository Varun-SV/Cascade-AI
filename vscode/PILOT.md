# Deciding whether to ship Cascade AI for VS Code

**Recommendation.** Run a two-week pilot with five developers who already use VS Code and Cascade. The product question is whether an in-editor review, with visible routing and cost, helps them complete a real code change faster than switching to the CLI or web app.

## Week 1 · First use and trust

- Install the same VSIX in a fresh profile. Ask each person to try the offline demo without coaching, then check their app key and review the sample from the [test guide](README.md). Record time to first useful answer and where they got stuck.
- Try a real change they have permission to send. Ask them to predict what will leave their editor and how routing affects cost before they confirm.
- Use a mix of Windows, macOS and Linux. Try a narrow sidebar, a high-contrast theme, keyboard-only use and a screen reader. Fix any setup or accessibility blocker before adding features.

## Week 2 · Repeat use

Ask each tester to use their normal workflow on one small review and the extension on a comparable review. Alternate which comes first. Record time to a decision, which finding or test they used, and reported cost. Check whether they voluntarily used Cascade in the editor on another day. Collect observations manually with permission. Keep source, keys and prompts out of feedback.

## Acceptance checklist

| Check | Expected result |
| --- | --- |
| Offline demo, no credentials | Sample report shows the empty-list issue, guard and tests. No model call. |
| Valid key, missing provider | Connection check lists the available routes. The live request explains how to configure a provider. |
| Invalid or revoked key | Actionable error without raw response or secrets. Replacement works without reload. |
| Review, Explain, Tests, Ask | Correct file and line range, explicit send confirmation, appropriate answer, source unchanged. |
| Empty or multiple selections, edit during confirmation | No code sent. The user can correct the selection and retry. |
| Cancel, slow network, double submit | A single request at most. Cancellation returns control. A later run succeeds. |
| Open, copy, clear, reload | No extra billing. Clear closes the report. Reload leaves no recent answer. |
| Local dashboard on and off | Local graph or setup guidance. Cloud credentials stay out of the dashboard. |
| Restricted Mode | Extension commands cannot send code. |
| Remove test build | Forget and revoke the app key, then uninstall cleanly. |

## Proposed decision rules

- **Continue** if at least four of five testers complete the initial live review without assistance and at least three return on two more days during the pilot. At least three should identify a concrete bug caught or test adopted. These thresholds are proposals for this small pilot.
- **Fix setup first** if people fail before their initial review. Consider Cascade sign-in if app keys are the recurring obstacle.
- **Pause expansion** if setup works but developers prefer the existing CLI or browser for the same task. Ask what made them switch away.
- **Hold release** for any unapproved transmission, unexpected edit, exposed credential, duplicate billed request, crash or unresolved accessibility blocker. Reproduce it with a harmless sample and add a regression test. Verify the fix on the affected system.

## Before Marketplace publication

Review the final diff and pilot results, confirm the publisher identity, replace the local test publisher in the manifest and workflow, test upgrades and uninstallation, and review privacy disclosures and accessibility. Publish only with a separate release decision.

A useful bug report includes the extension and VS Code versions, OS, route, safe reproduction steps, expected and actual behavior, and whether the issue repeated. Redact file paths and all sensitive data.
