---
title: Chat commands
nav: Chat commands
description: Reference for the commands the Alpaquitay AI harness chat understands: onboard, dora, pulso, deuda, economía, postmortem, diff, si aplicar, no, promover and si.
---

# Chat commands

Besides natural language, the chat in the **Work** tab understands a set of short commands. Type them **on their own**, as the whole message. Most of them are solved on your machine without calling any model, so they are free and fast. The command names are Spanish words; type them exactly as shown.

```video
title: onboard, dora, deuda and economía
src: media/evidence-chat-en.mp4
poster: media/evidence-chat-en.jpg
duration: 0:35
caption: The harness's local commands on a real project: first analysis, DORA signals, debt and session economy.
```

## Summary

| Command | What it does | Calls a model? |
|---|---|---|
| `onboard` | Analyses the project, detects build and test, writes ADR-001 and computes DORA. | No |
| `dora` | DORA + SPACE + DevEx report with real sources; anything without a source shows **N/D**. | No |
| `pulso` (pulse) | Shows or records (`pulso {json}`) the SPACE/DevEx pulse in `.alpaquitay/pulse.json`. | No |
| `deuda` (debt) | Shows the agentic debt meter. | No |
| `economía` or `economia` (economy) | Local operations versus model calls in the session. | No |
| `postmortem <text>` | Classifies a failure you paste (build, test, lint, write…). | No |
| `diff <path>` | Shows a file's pending diff in full. | No |
| `verificar PR <branch> [base]` | Compares the PR branch against its base, checks protected paths and secrets in added content and shows a bounded diff. | No |
| `si aplicar` (yes, apply) | Writes every pending diff with policy, review and a checkpoint. | No |
| `no` | Discards every pending diff. | No |
| `promover` (promote) | Turns the latest idea in the inbox into an epic of `spec.md`. | Yes |
| `si` (or `sí`, `dale`, `ok`, `confirmo`) | Confirms the route the harness proposed. | Depends on the route |

> [!NOTE]
> The chat needs an active provider to accept messages, even for these local commands. If there is none, you will see *«No hay proveedor AI disponible»* (no AI provider available).

## onboard

Running `onboard` saves the contract verification; detecting a stack alone does not open the gate. For an unknown stack, confirm the commands with `onboard {"build":"build command","test":"test command"}`.

The best first step in any project, especially a legacy one. Locally, it produces:

- **Project fingerprint:** frameworks, real source folders and entry points. It never assumes `src/`.
- **Platform contract:** the test, build and lint commands for your stack (stored in `.alpaquitay/platform.json`). If it cannot confirm them it says so (*sin verificar — confirma tu comando*: unverified, confirm your command).
- **ADR-001:** a first decision record with the stack, the sources and the harness rule (every write goes through diff, policy and checkpoint), in `.alpaquitay/ADR-001-onboard.md`.
- The repository's **DORA level**.

It also **removes 10 debt points**. Run it once when you start, and again if your stack changes.

## dora

Builds a **DORA + SPACE + DevEx** report where every metric declares its source and status: **measured** (📏), **proxy** (≈, derived from real data but not the exact event) or **N/D** (no connected source, with the reason and what would be needed). It never invents numbers.

| Layer | Source | What it provides |
|---|---|---|
| Local Git | `git log` with real dates, tags and merges to the delivery branch | Deployment frequency (proxy: merges + tags), lead time (proxy: commit → merge), change failure and rework rates (fix/revert commits touching files changed in the previous 30 days) |
| GitHub CLI | Authenticated `gh` (optional, no dependencies) | PR lead time (created → merged), merge frequency, CI health and MTTR via incident-labelled issues |
| Manual pulse | `.alpaquitay/pulse.json` (`pulso` command) | SPACE (satisfaction, performance, activity, collaboration, efficiency) and DevEx (feedback cycles, cognitive load, flow state) |

What Git cannot know —real production deployments and incidents— shows as proxy or **N/D** with the integration it needs (PagerDuty, incident.io, labelled issues…). The report header shows coverage: how many metrics are measured, proxied or missing a source. The final level is **indicative** and is only computed when at least two signals have data.

## pulso

SPACE and DevEx cannot be measured from Git: they reflect the team's perception. `pulso` records them by hand in `.alpaquitay/pulse.json`:

```text
pulso {"space":{"satisfaction":4,"performance":4,"activity":3,"collaboration":4,"efficiency":3},"devex":{"feedbackCycleHours":24,"cognitiveLoad":2,"flowState":4}}
```

With no arguments it shows the latest pulse and its age. Scales are 1-5 (for cognitive load, 5 is worse). A pulse older than 90 days is shown as a proxy. Version `pulse.json` if you want to keep history.

## deuda

Shows the score (0 to 100), a bar and the status: *sana* (healthy), *alta — revisa antes de seguir* (high, from 70) or *techo roto — paga deuda antes de Build* (ceiling broken, from 100). The point rules are in [How the harness thinks](../harness/#agentic-debt).

## economía

Counts the operations solved locally (free) against model calls. Each confirmed Build costs 2 to 4 calls. Useful when you pay per use for a cloud provider.

## postmortem

Paste a failure after the word:

```text
postmortem npm ERR! Test failed. See above for more details.
  ● bookings › does not allow booking a taken court
    expect(received).toBe(expected)
```

It classifies it (build, test, lint, diagnostics, write or unknown), suggests the likely cause and the next step, with your project's test command. It runs nothing. The harness also writes an automatic, blameless postmortem when a board task fails.

## diff, si aplicar and no

You can also click **Apply & run gates** or **Discard all** in the **Changes** tab. Both buttons act on every pending diff; **Apply & run gates** runs the same reviews, checkpoint and gates as `si aplicar`.

After the agent generates changes, the chat lists the **pending diffs**. Nothing is written yet.

- `diff src/bookings/calendar.ts` shows that file's full diff.
- `si aplicar` writes **all** pending files. First it checks the debt ceiling and that the folder is writable, saves a Git checkpoint and passes each file through the policy and the automatic review. A blocked file is not written; the rest are.
- `no` discards them all.

## verificar PR

Compares a PR branch against its base **locally**, without applying anything or switching branches:

```text
verificar PR origin/feature/widget contra main
```

The review opens in the **Changes** tab: a verdict (*pass*, *warn* or *block*), added and removed lines, blockers and warnings, touched files with colored diffs and a filter to search by path. Above the diff it adds the context of the change:

- **Traceability**: `spec.md` tasks cited as `#SPEC-007` or `[SPEC: 007]` in commits, or `SPEC-007` in the branch name, plus related ADRs. If nothing links to `spec.md`, the PR is flagged as an **orphan**: a warning, not a blocker.
- **Dependency direction**: `domain/`, `application/`, `infrastructure/` and `presentation/` folders block; convention names such as `services/` or `controllers/` only warn.
- **Blast radius**: symbols that changed and the files importing them.
- **AI review**: if a provider is configured, it receives a briefing (spec, ADRs and signatures) and its architecture analysis appears in the same view.

The gate and blast radius are heuristics and do not replace human review. It is a fast preliminary review: it does not run the PR's build or tests. The same flow is available as the **Alpaquitay AI: Verify Pull Request** command in the palette and the quick menu.

## promover

Takes the latest idea in the inbox (`.alpaquitay/ideas.json`) and adds it to `spec.md` as an epic with tasks. Since it writes `spec.md`, it first checks the folder and saves a checkpoint.

## si

When the harness is unsure, or the route is *Deep* (a specialist), it proposes the route and waits. Reply `si` to go ahead with it; anything else is treated as a new message.
