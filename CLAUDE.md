# Money Assistant

## Plans

Write plans, research and design notes in `Plans/` in the root of the main checkout. The folder is git-ignored, because this repository is public and plans are not published.

- In a git worktree, still use the main checkout's `Plans/` (the first entry of `git worktree list`). A `Plans/` inside the worktree is lost when the worktree is removed.
- Do not put plans in `docs/`, commit them, or link to them from code, README or commit messages.
- What users need to know goes in `README.md` and the guides in `docs/`; what builders need goes in `docs/development.md`.

## Commits and pull requests

The history of this repository names its author only.

- No AI attribution. Do not add `Co-Authored-By` lines for Claude or any other AI tool to a commit message, and no "Generated with …" line to a commit, pull request, issue or comment. This overrides the tool's own default.
- Commit with the name and e-mail address set in this repository's git configuration (the author's GitHub `noreply` address). Do not change them, and do not put any other e-mail address of the author into a commit, a tag or a file.
