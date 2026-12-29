# Deciding whether to ship Cascade AI for VS Code

**Recommendation.** Run a two-week pilot with five developers who already use VS Code and Cascade. The product question is whether an in-editor review, with visible routing and cost, helps them complete a real code change faster than switching to the CLI or web app.

## Week 1 · First use and trust

- Install the same VSIX in a fresh profile. Ask each person to sign in, start a chat, and follow up about a selection from the [test guide](README.md). Record time to first useful answer and where they got stuck.
- Try a real change they have permission to send. Ask them to predict what will leave their editor and how routing affects cost before they confirm.
- Use a mix of Windows, macOS and Linux. Try a narrow sidebar, a high-contrast theme, keyboard-only use and a screen reader. Fix any setup or accessibility blocker before adding features.

## Week 2 · Repeat use

Ask each tester to use their normal workflow on one small review and the extension on a comparable review. Alternate which comes first. Record time to a decision, which finding or test they used, and reported cost. Check whether they voluntarily used Cascade in the editor on another day. Collect observations manually with permission. Keep source, keys and prompts out of feedback.

## Acceptance checklist

| Check | Expected result |
| --- | --- |
| Fresh install and upgrade from 0.1.2, 0.2.0 or 0.3.0 | Sign-in screen in a fresh profile. Existing credentials and saved chats still work. |
| Account menu → Preview agent activity → Replay example | A labeled offline example demonstrates parallel workers, the tree and summaries without a call or history entry. |
| Live activity on an updated server | A run shows the agents actually used. The view stays open during streaming and folds after success. Public summaries appear only when reported. |
| Old server, older chat and Fast route | A reply works without activity metadata. Fast has one agent when reported. There are no simulated stages on real requests. |
| A long run on **Quality**, over five minutes | It goes on while agents are at work, in the chat and in a review of a selection. It is not cut off. |
| An answer that Cascade corrects at the end | The corrected answer replaces the text on screen. No error. |
| An answer with a table, a rule and a link | The table is one, and scrolls in a narrow sidebar. The address of the link is shown and opens nothing. |
| Stopped or interrupted run | The timer stops. Incomplete agents and stopped replies remain identifiable after reload. |
| Cascade, Google and GitHub | Check account and consent in the browser. Denial and cancellation allow a fresh attempt. Sign-out returns to sign-in. |
| Unattached question and follow-up | Answers arrive in the sidebar. No file access is required. The follow-up has the previous exchange. |
| Stop, then ask a different question | No second submission. Stopped answer is marked and omitted from future context. |
| Selection, active file, project files and outline | Preview matches the snapshot. Cancel sends nothing. Remove or switch chats to drop pins. |
| History | Search, rename and reopen. Reload keeps chats and drops snapshots. A different project has separate history. Delete and clear require confirmation. |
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
- **Fix setup first** if people fail before their initial answer. Record whether the obstacle was browser return, consent, provider setup or workspace trust.
- **Pause expansion** if setup works but developers prefer the existing CLI or browser for the same task. Ask what made them switch away.
- **Hold release** for any unapproved transmission, unexpected edit, exposed credential, duplicate billed request, crash or unresolved accessibility blocker. Reproduce it with a harmless sample and add a regression test. Verify the fix on the affected system.

## Before Marketplace publication

Review the final diff and pilot results, confirm the publisher identity, replace the local test publisher in the manifest and workflow, test upgrades and uninstallation, and review privacy disclosures and accessibility. Publish only with a separate release decision.

A useful bug report includes the extension and VS Code versions, OS, route, safe reproduction steps, expected and actual behavior, and whether the issue repeated. Redact file paths and all sensitive data.
