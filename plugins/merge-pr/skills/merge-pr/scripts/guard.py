"""Verify a same-repository PR checkout. Only sync writes to Git."""
import argparse
import json
import re
import subprocess
import sys


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def read(*args):
    return subprocess.check_output(args, text=True).strip()


def checkout(repo, branch, sha):
    allowed = {prefix + repo.lower() + suffix
               for prefix in ("https://github.com/", "git@github.com:", "ssh://git@github.com/")
               for suffix in ("", ".git")}
    for mode in ([], ["--push"]):
        urls = read("git", "remote", "get-url", *mode, "--all", "origin").splitlines()
        require(len(urls) == 1 and urls[0].lower() in allowed, "Unexpected origin URL")
    require(read("git", "symbolic-ref", "HEAD") == "refs/heads/" + branch,
            "Current branch differs from PR")
    require(read("git", "rev-parse", "HEAD") == sha, "Unexpected checkout SHA")
    require(not read("git", "--no-optional-locks", "status", "--porcelain", "--untracked-files=all"),
            "Dirty checkout")


def target(repo, number):
    pr = json.loads(read("gh", "api", "--hostname", "github.com", f"repos/{repo}/pulls/{number}"))
    require(pr["state"] == "open" and pr["number"] == number, "Wrong or closed PR")
    head, base = pr["head"], pr["base"]
    for ref in (head, base):
        require(ref["repo"] and ref["repo"]["full_name"].lower() == repo.lower(),
                "Expected a same-repository PR")
        require(re.fullmatch("[0-9a-f]{40}", ref["sha"]), "Invalid SHA")
        read("git", "check-ref-format", "refs/heads/" + ref["ref"])
    require(head["ref"] not in (base["ref"], "main", "master", head["repo"]["default_branch"]),
            "Refusing to rewrite a base or default branch")
    return head["ref"], head["sha"], base["ref"], base["sha"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["verify", "sync"])
    parser.add_argument("repo")
    parser.add_argument("number", type=int)
    parser.add_argument("--head")
    parser.add_argument("--base")
    args = parser.parse_args()
    require(re.fullmatch(r"[A-Za-z0-9-]+/[\w.-]+", args.repo) and args.number > 0, "Invalid PR")
    original = target(args.repo, args.number)
    branch, sha, base, tip = original
    checkout(args.repo, branch, sha)
    print(f"Verified {args.repo} #{args.number} {branch}@{sha} into {base}@{tip}", flush=True)
    if args.action == "verify":
        return
    require((args.head, args.base) == (sha, tip), "Expected both reviewed SHAs")
    subprocess.run(["git", "fetch", "--no-tags", "origin", "refs/heads/" + base], check=True)
    require(read("git", "rev-parse", "FETCH_HEAD") == tip, "Base moved")
    checkout(args.repo, branch, sha)
    result = subprocess.run(["git", "merge-base", "--is-ancestor", tip, sha])
    if result.returncode == 0:
        return
    require(result.returncode == 1, "Cannot establish ancestry")
    require(target(args.repo, args.number) == original, "PR changed before rebase")
    checkout(args.repo, branch, sha)
    subprocess.run(["git", "rebase", "--no-update-refs", tip], check=True)
    new_sha = read("git", "rev-parse", "HEAD")
    require(target(args.repo, args.number) == original, "PR changed during rebase")
    checkout(args.repo, branch, new_sha)
    ref = "refs/heads/" + branch
    subprocess.run(["git", "push", "--no-follow-tags", "--force-with-lease=" + ref + ":" + sha,
                    "origin", new_sha + ":" + ref], check=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, ValueError, TypeError, KeyError, AttributeError):
        sys.exit("Stopped. Verify PR and checkout state before continuing.")
