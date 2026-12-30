# Engineering standards

| Document | Covers |
|---|---|
| [workflow.md](workflow.md) | From issue to merged PR, coordination between parallel agents, architectural changes, definition of done |
| [coding-standards.md](coding-standards.md) | TypeScript, naming, structure, errors, logging, dependencies |
| [testing.md](testing.md) | Test layers, commands, local CI recipe |
| [email-templates.md](email-templates.md) | Writing and testing email templates (FR / AR-RTL / EN), #227 |
| [security-baseline.md](security-baseline.md) | Security controls, how each is checked (authorization matrix), review findings (#171) |

These apply equally to developers and to Claude Code (or any other) agents. Claude Code loads the same rules automatically from [`CLAUDE.md`](../../CLAUDE.md) and [`.claude/rules/`](../../.claude/rules/workflow.md); other agents start from [`AGENTS.md`](../../AGENTS.md).
