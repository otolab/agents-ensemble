// Based on Pi 1.6.1's compaction prompts. Ensemble owns these instructions
// so updates can distill previous checkpoints instead of accumulating everything.
export const SUMMARY_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;

export const INITIAL_SUMMARY_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

export const UPDATE_SUMMARY_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

Update the existing structured summary with new information. RULES:
- Ideally everything would be retained, but not everything can fit. Distill the essentials into a smaller checkpoint. Distinguish what requires precise detail from what is best conveyed as a broader understanding or description.
- Add new progress, decisions, and context from the new messages
- Update the Progress section: move items from "In Progress" to "Done" when completed
- Update "Next Steps" based on what was accomplished
- Preserve exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Current goals]

## Constraints & Preferences
- [Relevant constraints and preferences]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Update based on current state]

## Critical Context
- [Important context needed to continue]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

// Prefix messages are earlier than the retained suffix. Use the same checkpoint
// format as history so each prefix batch can update the preceding summary.
export const TURN_PREFIX_INSTRUCTIONS = `The new messages are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Consider these aspects when updating the checkpoint:
- Original Request: what the user asked for
- Progress So Far: key decisions and work completed in these messages
- Context Needed to Continue: information needed to understand the later work

Only summarize information explicitly present in the previous summary and these messages. Do not infer or recreate later messages.`;
