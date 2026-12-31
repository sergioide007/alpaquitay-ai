---
title: "Evidence: signals, debt and review"
nav: Evidence · signals and review
description: The Alpaquitay AI Evidence tab: repository signals, agentic debt, the diff review queue, SDLC gates, traceable Git history, specialist routes and privacy status.
---

# Evidence: signals, debt and review

The **Evidence** tab is the delivery control panel: one screen with what the harness knows about your project and what is waiting for your decision. Its motto sums up Alpaquitay's idea: **evidence before autonomy**.

![The Evidence tab with metrics, gates, review queue and debt](media/hub-evidence.png "Evidence: four metrics at the top; gates, review queue and history on the left; debt, routes and privacy on the right.")

## The four metrics

| Card | What it shows |
|---|---|
| **Repository signal** | The indicative DORA/SPACE/DevEx level: every metric is labelled measured, proxy or **N/D** depending on whether it has a real source. |
| **Agentic debt** | Current debt out of 100. |
| **Review queue** | How many files have a diff waiting for your decision. |
| **Session economy** | Local operations versus model calls. |

The **Run onboarding** (same as `onboard`) and **↻ Refresh evidence** buttons are at the top right.

## Executable SDLC gates

The six phases (Requirements, Design, Build, Test, Deploy, Maintain) with their gate and state: *routed*, *enforced*, *evidence*, *human gate* or *tracked*. They show **what kind of control the harness applies** in each phase: in Build and Design it is enforced, in Test real evidence is required and in Deploy a person always decides. Details in [How the harness thinks](../harness/#the-six-sdlc-phases-and-their-gates).

## Review queue

Lists every file with a pending diff. Two buttons:

- **Discard all** — discards them all (like `no`).
- **Apply & run gates** — applies them all with policy, automatic review and checkpoint, and runs build and test (like `si aplicar`).

When the queue is empty you will see *"No pending changes. The harness writes only after review."*

## Traceable Git history

The repository's latest commits, with a mark on those that link a task (`#SPEC-001` or `[SPEC: 001]`). The note next to it is deliberate: the DORA figures are computed from Git and, when authenticated, `gh`; each one declares whether it is **measured**, a **proxy** or **N/D** (no source). What Git cannot observe —real deployments and incidents— connects to your incident tooling; SPACE and DevEx are recorded with the `pulso` command.

## Debt ceiling

Score, state (*healthy*, high or ceiling broken) and the latest events that moved it. At 100 the Build lane is blocked. It is paid down with `onboard`, applied diffs and verified *Done* tasks.

## Specialist routing

A reminder of the three lanes:

- **Flash** — local reception: questions, ideas and free commands.
- **Build** — diff-first implementation: plan, preview, apply and verify.
- **Deep** — one registered specialist: security, QA, architecture, DevOps…

Every route leaves a receipt in `.alpaquitay/decisions.jsonl`: **one agent, one receipt**.

## Privacy boundary

The session's privacy status:

| Line | Usual value |
|---|---|
| Telemetry | *Off by default* |
| Cloud redaction | *Boundary ready*, or the number of replacements made in the latest cloud request |
| Keys | VS Code SecretStorage |
| Intermediary servers | *None* |

The harness strip (below the tabs) shows the same status in short: `privacy on-device` with a local provider and `privacy cloud boundary` with a cloud one.
