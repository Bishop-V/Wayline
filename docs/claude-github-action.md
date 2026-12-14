# Claude on GitHub

Two workflows run Claude Code on GitHub's own runners, through [anthropics/claude-code-action](https://github.com/anthropics/claude-code-action). Nothing runs on Wayline's servers.

| Workflow | What it does | When it runs |
| --- | --- | --- |
| [Claude review](../.github/workflows/claude-review.yml) | Reviews the pull request against [AGENTS.md](../AGENTS.md) and posts a comment plus inline notes. | A pull request in this repository is opened, reopened or marked ready for review. |
| [Claude](../.github/workflows/claude.yml) | Answers, and can push changes, when someone writes `@claude`. | A comment, review or issue that mentions `@claude`. |

Later pushes to a pull request don't start a new review. Write `@claude review this again` in the pull request to ask for one.

## Who can start it

The repository is public, so the workflows are set up so that only people with write access can spend the plan:

- The action itself checks that whoever triggered it has write access to the repository, and stops otherwise. On a pull request, the pull request's author must have write access too.
- GitHub Apps and bots can't start it, because `allowed_bots` is left empty. That includes Copilot's pull requests, which Claude or Gemini review by hand as the rules in Linear say.
- `allowed_non_write_users` is left empty, so the write-access check can't be skipped.
- Pull requests from forks are skipped. GitHub gives them no secrets, and the action skips them unless `allow_fork_prs` is set.
- The `@claude` workflow only starts a runner when the comment's author is the owner, a member or a collaborator, so a stranger's `@claude` doesn't even start a job.

See the action's [security notes](https://github.com/anthropics/claude-code-action/blob/main/docs/security.md) for the details.

## Permissions

- **Claude review:** reads the code and writes pull request comments (`contents: read`, `pull-requests: write`). Its tools are limited to reading the diff and posting comments.
- **Claude:** can push branches and comment on issues and pull requests (`contents: write`, `pull-requests: write`, `issues: write`), and read CI results (`actions: read`).
- Both have `id-token: write`, which the action uses to get a short-lived token for the Claude GitHub app.

## Setting it up

The repository owner does this once. Nobody else needs, or should see, the token.

1. Install the Claude GitHub app on this repository: https://github.com/apps/claude
2. On a computer with Claude Code signed in to the Claude plan that should pay, run `claude setup-token` and copy the token it prints.
3. In the repository, open **Settings → Secrets and variables → Actions → New repository secret**. Name it `CLAUDE_CODE_OAUTH_TOKEN` and paste the token.

To stop the workflows, delete the secret or disable them under **Actions**. Each review and each `@claude` answer counts toward the plan's usage limits.
