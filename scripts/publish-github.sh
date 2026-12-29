#!/bin/bash
# Publishes today's files to the public GitHub copy as ONE clean commit, without the working history.
#
# Why not `git push origin main`: an unpublished commit in main's history holds two real OU names (the files of today do not), and history is
# what a push publishes. jbromberg decided on 2026-12-28: GitHub gets a clean copy; the full history stays on the lab git box.
#
#   bash scripts/publish-github.sh           shows what it would do, runs every check, pushes nothing
#   bash scripts/publish-github.sh --push    does it (git asks for the GitHub user name and a token: type them in a terminal, never in a prompt)
#
# The token: a fine-grained one for this repository only, "Contents: read and write", expiring tomorrow. It is used once and NOT saved: this
# computer's git keeps every password it is given in a plain file (credential.helper store), so the push below switches that off.
#
# The first time, GitHub's repository is either new and empty (best: GitHub keeps replaced commits readable to anyone who knows their number, so
# only deleting and re-creating the repository really removes the old history), or it still holds the old history, which is then REPLACED (a
# force-push to GitHub only, refused if somebody pushed there meanwhile). After that each run adds one commit on top of GitHub's own. It never
# touches the local branches or the git box.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
export PATH="$HOME/.local/node/bin:$PATH"
stop() { echo "publish-github: $*" >&2; exit 1; }

case "${1:-}" in ''|--push) ;; *) stop "unknown option $1 (only --push)";; esac
git remote get-url origin | grep -q 'github\.com' || stop "the remote 'origin' is not GitHub"
[ -z "$(git status --porcelain)" ] || stop "there are uncommitted changes: commit them first"
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || stop "check out main first"
case "$(git config user.email)" in *@users.noreply.github.com) ;; *) stop "git's user.email here is not the GitHub noreply address, and the commit would show it";; esac

# What GitHub holds now: its main, or nothing (a new repository). A GitHub that cannot be read is neither: stop, never guess "empty".
heads=$(GIT_TERMINAL_PROMPT=0 git ls-remote --heads origin 2>/dev/null) || stop "GitHub could not be read. If the repository was just re-created it must be public and have the same name"
public=$(awk '$2 == "refs/heads/main" { print $1 }' <<<"$heads")
[ -n "$public" ] || [ -z "$heads" ] || stop "GitHub has branches but no main: look at it by hand first"
[ -z "$public" ] || git fetch --quiet origin main
tree=$(git rev-parse 'main^{tree}')
[ -z "$public" ] || [ "$tree" != "$(git rev-parse "$public^{tree}")" ] || { echo "publish-github: GitHub already has these files. Nothing to do."; exit 0; }

message="’Gansett Tech Inventory as of $(date +%F)"
if [ -z "$public" ]; then
  first=empty; snapshot=$(git commit-tree "$tree" -m "$message")
elif git merge-base --is-ancestor "$public" main; then
  first=yes; snapshot=$(git commit-tree "$tree" -m "$message") # GitHub still holds the old working history: start it over
else
  first=no; snapshot=$(git commit-tree "$tree" -p "$public" -m "$message")
fi

# Both checks must be able to run (GTI_REQUIRE_REAL_DATA=1): a check without the real values to look for is a failure, not a pass.
export GTI_REQUIRE_REAL_DATA=1
node app/test/run.js district || stop "a file of today holds a real district value: nothing was pushed"
# Every file of the new commit is checked, also those GitHub already has: an empty tree is the starting point.
nothing=$(git commit-tree "$(git hash-object -t tree /dev/null)" -m nothing)
node scripts/check-history.js "$nothing..$snapshot" || stop "the new commit holds a real district value: nothing was pushed"

echo
git --no-pager diff --shortstat "${public:-$nothing}" "$snapshot"
if [ $first = empty ]; then echo "GitHub's repository is empty: this will be its first and only commit."
elif [ $first = yes ]; then echo "First time: this one commit REPLACES the $(git rev-list --count "$public") commits on GitHub's main."
else echo "This adds one commit on top of GitHub's main."; fi
[ "${1:-}" = --push ] || { echo "Checked only, nothing was pushed. To publish: bash scripts/publish-github.sh --push"; exit 0; }

# -c credential.helper= : the token is typed, used and forgotten, never written to ~/.git-credentials where every agent on this computer could use it.
if [ $first = yes ]; then git -c credential.helper= push --force-with-lease="main:$public" origin "$snapshot:refs/heads/main"
else git -c credential.helper= push origin "$snapshot:refs/heads/main"; fi
echo "publish-github: done."
