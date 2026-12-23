---
name: route-work
description: Pick which worker, model and machine should take a job, from the kind of work and how much of each limit is used. Use when splitting work, choosing between a subagent, Codex, Claude or a remote machine, and when someone asks "who should take this" or "how are the limits".
---

# Routing work

## 1. Look at the limits
`teamup limit` shows what recent jobs reported; `teamup limit --fresh` asks Claude again with a tiny request. A sensible line: no new big jobs on a worker above 80% of its 5-hour window or 85% of its week. When a worker is out of limit, use the other provider or wait for the reset.

## 2. Pick by kind of work
| Work | First choice | Otherwise |
|---|---|---|
| Plan, decision, judgement | the lead | ask the person |
| Public text (posts, replies, release notes) | `writer` role | the lead |
| Wide reading, source scan, candidate list | `researcher` role | `teamup codex --role researcher` |
| Clearly specified code or data change | `implementer` role | `teamup codex --write` |
| Long mechanical batch (labeling, cleanup, conversion) | `teamup claude --write` in batches | `teamup codex --write`, or `--remote` |
| Code review, bug hunt, second opinion | `teamup codex --role reviewer` | `reviewer` role |
| Checking finished work | the provider that did NOT do it | a `reviewer` with a clean context |
| GPU or heavy work (render, transcription, embeddings) | remote machine (remote-box) | none |
| One rate-limited or paid search tool | exactly one worker, nobody else in parallel | none |

## 3. Pick the model
Smallest that can do it: haiku for classification and conversion, sonnet for research and implementation (default), opus for decisions, wording and review.

## 4. How much to split
- One file or a few commands: do not split.
- Independent parts: start them together.
- Three or more independent parts in a long job: lead-mode.
