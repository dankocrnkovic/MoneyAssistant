# Money Assistant

## Plans

Write plans, research and design notes in `Plans/` in the root of the main checkout. The folder is git-ignored, because this repository is public and plans are not published.

- In a git worktree, still use the main checkout's `Plans/` (the first entry of `git worktree list`). A `Plans/` inside the worktree is lost when the worktree is removed.
- Do not put plans in `docs/`, commit them, or link to them from code, README or commit messages.
- What users need to know goes in `README.md` and the guides in `docs/`; what builders need goes in `docs/development.md`.
