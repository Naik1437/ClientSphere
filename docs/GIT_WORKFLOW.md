# Git collaboration (A10)

- Trunk `main` is protected: PR required, 1 approving review, CODEOWNERS review for `apps/api/prisma/` and `.github/`, required checks `api`, `web`, `intelligence`, `e2e`, `security`, no force-push.
- Work on `feat/*`, `fix/*`, `docs/*` branches; Conventional Commit style messages; squash merge.
- Migrations: one reviewed, additive migration per PR; never edit an applied migration.

## Branch protection (run once after the repo exists; needs repo admin)
```
gh api -X PUT repos/<owner>/<repo>/branches/main/protection --input - <<'JSON'
{ "required_status_checks": { "strict": true, "contexts": ["api","web","intelligence","e2e","security"] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 1, "require_code_owner_reviews": true },
  "restrictions": null }
JSON
```
**Status in this build: not applied.** There is no GitHub remote, so there is no PR history, no independent reviewer, and no protected branch to show. A10.F01-F04 therefore cannot be VERIFIED here (the repository currently has local commits on `main` only).
