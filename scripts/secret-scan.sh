#!/usr/bin/env bash
#
# Fails if anything that looks like a credential is committed.
#
# Scans tracked files only. Untracked working-tree files are not the concern here:
# the question is what is in the repository, not what is on someone's disk.
#
# This is a backstop, not a security control. It catches the ordinary accident of
# pasting a key into a file and committing it. It will not catch a secret that does
# not match one of these shapes, and it cannot un-leak anything already pushed.

set -euo pipefail

self="scripts/secret-scan.sh"
status=0

# name|pattern
patterns=(
  "Anthropic API key|sk-ant-[A-Za-z0-9_-]{16,}"
  "OpenAI API key|sk-[A-Za-z0-9]{32,}"
  "GitHub token|gh[pousr]_[A-Za-z0-9]{16,}"
  "GitHub fine-grained token|github_pat_[A-Za-z0-9_]{20,}"
  "Slack token|xox[abprs]-[A-Za-z0-9-]{10,}"
  "AWS access key id|AKIA[0-9A-Z]{16}"
  "Private key block|-----BEGIN [A-Z ]*PRIVATE KEY-----"
  "Google API key|AIza[0-9A-Za-z_-]{35}"
)

echo "scanning $(git ls-files | wc -l | tr -d ' ') tracked files"

for entry in "${patterns[@]}"; do
  name="${entry%%|*}"
  pattern="${entry#*|}"

  # -I skips binary files. The scanner excludes itself, since it necessarily
  # contains every pattern it looks for.
  if matches=$(git grep -I -n -E "$pattern" -- . ":(exclude)$self" 2>/dev/null); then
    echo "FAIL: possible $name committed"
    echo "$matches" | sed 's/^/  /'
    status=1
  fi
done

# .env holds real values by definition. Only .env.example belongs in the repository.
if git ls-files --error-unmatch .env >/dev/null 2>&1; then
  echo "FAIL: .env is tracked. Only .env.example belongs in the repository."
  status=1
fi

if [ "$status" -eq 0 ]; then
  echo "ok: no credential patterns found in tracked files"
fi

exit "$status"
