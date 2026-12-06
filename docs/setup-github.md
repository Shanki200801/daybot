# GitHub setup (activity)

daybot reads your public and private activity through the Events API. If AI is on, it summarises that activity with Cloudflare Workers AI in your own account; no extra token is needed.

**Use dedicated, narrow tokens, one per account.** Never paste the token from `gh auth token` or a classic token with broad scopes: those can delete repos and administer orgs, and daybot needs none of that.

## Personal account

Create a **fine-grained token**: <https://github.com/settings/personal-access-tokens/new>

- Resource owner: your account. Repository access: **All repositories**.
- Repository permissions: **Metadata: Read-only**, **Contents: Read-only**.
- Expiry: up to 1 year. daybot warns in the digest ("⚠️ token rejected") once it expires.

Paste it under **GitHub summary → Personal token**, and set **Personal GitHub username**.

## Work account

Create a fine-grained token on the work account, with the work org as **Resource owner**:

- Repository access: the repos you work in, or all.
- **Metadata: Read-only**, **Contents: Read-only**. Nothing else.
- Fine-grained tokens for an organisation may need **org owner approval**. Until it's approved, activity in org repos isn't visible.
- If the org uses SAML SSO and only allows classic tokens, create a classic token with **only** `repo` (or `public_repo`) and `read:org`, then **Configure SSO → Authorize** it for the org.

Paste it under **GitHub summary → Work token**, and set **Work GitHub username**.

## What gets counted

- Pushes. GitHub's events no longer include commit counts, so daybot counts pushes.
- PRs opened and merged.
- Reviews.
- Issues opened and closed.
- Comments.

All of it is counted for "yesterday" in your timezone. The Events API only covers the last 90 days and 300 events, which is plenty for one day.
