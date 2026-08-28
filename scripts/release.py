#!/usr/bin/env python3
"""Release the card and roll it out to Home Assistant.

A frontend card releases differently from an integration, in two ways worth
knowing:

  * **No Home Assistant restart.** A Lovelace resource is served to the
    browser, not imported into the Python process, so HA does not need
    bouncing. What does need convincing is the *browser*.

  * **Cache invalidation is HACS's job, but only if a release exists.** HACS
    registers the resource with a `?hacstag=<repoid><version>` query, and
    changes that tag when the version changes — so the browser sees a new URL
    and refetches. That only happens once HACS can see a new *release*; while
    a repo has no releases HACS tracks the branch and the tag never moves.
    Which is why this script publishes a real release rather than just
    pushing.

Steps: preflight -> tag + GitHub release -> make HACS re-read the repo ->
install -> confirm the resource's cache tag actually changed -> optionally
reload open dashboards.

Setup (once), in `.env.deploy` beside this repo (gitignored):

    HA_URL=https://your-ha-host
    HA_TOKEN=<long-lived access token>

Usage:

    python3 scripts/release.py                  # full release + rollout
    python3 scripts/release.py --no-release     # skip tagging; refresh + install
    python3 scripts/release.py --reload-browsers
    python3 scripts/release.py --dry-run
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from _ws import HaWebSocket, WebSocketError  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[1]
CARD = ROOT / "dist" / "woodfire-grill-card.js"
ENV_FILE = ROOT / ".env.deploy"
REPO = "SchubmannM/ninja-woodfire-card"
RESOURCE_HINT = "woodfire-grill-card"


def load_env() -> tuple[str, str]:
    if not ENV_FILE.exists():
        sys.exit(
            f"missing {ENV_FILE.name}. Create it with:\n"
            "    HA_URL=https://your-ha-host\n"
            "    HA_TOKEN=<long-lived access token>"
        )
    env = {}
    for line in ENV_FILE.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            env[key.strip()] = value.strip().strip('"').strip("'")
    missing = {"HA_URL", "HA_TOKEN"} - env.keys()
    if missing:
        sys.exit(f"{ENV_FILE.name} is missing: {', '.join(sorted(missing))}")
    return env["HA_URL"].rstrip("/"), env["HA_TOKEN"]


def run(*args: str, check: bool = True) -> str:
    proc = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
    if check and proc.returncode != 0:
        sys.exit(f"$ {' '.join(args)}\n{proc.stderr.strip() or proc.stdout.strip()}")
    return proc.stdout.strip()


def card_version() -> str:
    """The version baked into the card — the single source of truth."""
    match = re.search(r'const VERSION\s*=\s*"([^"]+)"', CARD.read_text())
    if not match:
        sys.exit(f"could not find VERSION in {CARD.name}")
    return match.group(1)


RELEASE_BRANCH = "main"


def preflight(dry_run: bool) -> None:
    """Refuse to ship a card that does not parse or whose translations are broken."""
    print("==> preflight")

    # Releasing from the wrong branch is the likeliest mistake here, because
    # the PR branch deliberately omits this script — so its files show up as
    # untracked and the tree looks "dirty" for a reason that has nothing to do
    # with uncommitted work. Say which branch, rather than leaving someone to
    # work that out from a list of files.
    branch = run("git", "rev-parse", "--abbrev-ref", "HEAD")
    if branch != RELEASE_BRANCH:
        message = (f"on branch {branch!r}, not {RELEASE_BRANCH!r} — "
                   f"releases come from {RELEASE_BRANCH}.\n"
                   f"    git checkout {RELEASE_BRANCH}")
        if dry_run:
            print(f"    [dry-run] {message}")
        else:
            sys.exit(message)
    else:
        print(f"    on {branch}")

    dirty = run("git", "status", "--porcelain")
    if dirty:
        listing = "\n".join(f"      {line}" for line in dirty.splitlines())
        if dry_run:
            print(f"    [dry-run] working tree is dirty:\n{listing}")
        else:
            sys.exit("working tree is not clean — commit or stash first:\n"
                     + listing)
    else:
        print("    working tree clean")
    for label, args in (
        ("syntax", ("node", "--check", str(CARD))),
        ("i18n tests", ("node", str(ROOT / "test" / "i18n.test.mjs"))),
    ):
        proc = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
        if proc.returncode != 0:
            sys.exit(f"    {label} FAILED\n{proc.stdout}{proc.stderr}")
        print(f"    {label} ok")


def publish_release(tag: str, version: str, dry_run: bool) -> None:
    print(f"==> releasing {tag}")
    if run("git", "tag", "-l", tag):
        print(f"    tag {tag} already exists")
    elif dry_run:
        print(f"    [dry-run] would tag and push {tag}")
    else:
        run("git", "tag", "-a", tag, "-m", f"Release {version}")
        run("git", "push", "origin", tag)
        print(f"    tagged and pushed {tag}")

    if run("gh", "release", "view", tag, "--repo", REPO, "--json", "tagName",
           check=False):
        print(f"    release {tag} already published")
    elif dry_run:
        print(f"    [dry-run] would publish release {tag}")
    else:
        run("gh", "release", "create", tag, "--repo", REPO, "--title", tag,
            "--generate-notes")
        print(f"    published release {tag}")


def resource_tag(ha: HaWebSocket) -> tuple[str | None, str | None]:
    """The card's Lovelace resource URL and its cache-busting tag."""
    reply = ha.call({"type": "lovelace/resources"})
    for res in reply.get("result") or []:
        url = str(res.get("url", ""))
        if RESOURCE_HINT in url:
            match = re.search(r"hacstag=(\d+)", url)
            return url, (match.group(1) if match else None)
    return None, None


def hacs_repo(ha: HaWebSocket) -> dict | None:
    reply = ha.call({"type": "hacs/repositories/list"})
    for repo in reply.get("result") or []:
        if str(repo.get("full_name", "")).lower() == REPO.lower():
            return repo
    return None


def find_update_entity(url: str, token: str) -> str | None:
    """The HACS update entity for this repository.

    Matched on `release_url`, which HACS sets to the repository URL. Matching
    on the name instead is ambiguous: the integration's entity is
    `update.ninja_woodfire_update` and this card's is
    `update.ninja_woodfire_grill_card_update`, so any substring rule loose
    enough to find one will also find the other.
    """
    request = urllib.request.Request(
        f"{url}/api/states",
        headers={"Authorization": f"Bearer {token}",
                 "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as resp:
        states = json.loads(resp.read().decode())
    wanted = REPO.lower()
    for state in states:
        entity_id = str(state.get("entity_id", ""))
        if not entity_id.startswith("update."):
            continue
        release_url = str((state.get("attributes") or {}).get("release_url") or "")
        if wanted in release_url.lower():
            return entity_id
    return None


def rest_service(url: str, token: str, domain: str, service: str, **data) -> None:
    body = json.dumps(data).encode()
    request = urllib.request.Request(
        f"{url}/api/services/{domain}/{service}", data=body, method="POST",
        headers={"Authorization": f"Bearer {token}",
                 "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60):
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-release", action="store_true",
                       help="skip tagging/releasing; still refresh and install")
    parser.add_argument("--reload-browsers", action="store_true",
                       help="reload open dashboards afterwards via browser_mod")
    parser.add_argument("--dry-run", action="store_true",
                       help="print the plan without changing anything")
    args = parser.parse_args()

    url, token = load_env()
    version = card_version()
    tag = f"v{version}"
    print(f"card version {version}\n")

    preflight(args.dry_run)
    if not args.no_release:
        publish_release(tag, version, args.dry_run)

    try:
        ha = HaWebSocket(url, token)
    except (WebSocketError, OSError) as err:
        sys.exit(f"could not reach Home Assistant: {err}")

    with ha:
        before_url, before_tag = resource_tag(ha)
        print("\n==> Home Assistant")
        print(f"    resource : {before_url or '(not registered as a Lovelace resource)'}")
        print(f"    cache tag: {before_tag or '(none)'}")

        repo = hacs_repo(ha)
        if repo is None:
            print(f"\n    {REPO} is not in HACS. Add it as a custom repository")
            print("    (HACS -> three-dot menu -> Custom repositories, category")
            print("    'Dashboard'), then run this again.")
            return 1

        if args.dry_run:
            print(f"\n    [dry-run] would refresh HACS and install {tag}")
            return 0

        # HACS caches a repository's release list, so a release published
        # seconds ago is invisible until it re-reads. This is the "Update
        # information" action in the HACS UI.
        print("\n==> making HACS re-read the repository")
        ha.call({"type": "hacs/repository/refresh", "repository": str(repo["id"])})
        available = None
        for _ in range(12):
            time.sleep(2)
            repo = hacs_repo(ha) or repo
            available = repo.get("available_version")
            if available == tag:
                break
        print(f"    installed={repo.get('installed_version')!r} available={available!r}")
        if available != tag and repo.get("installed_version") != tag:
            print(f"    HACS still cannot see {tag}. If this is the repo's first")
            print("    release, give it a moment and re-run, or use HACS ->")
            print("    Update information.")
            return 1

        already_installed = repo.get("installed_version") == tag
        installed_now = False

        if already_installed:
            # Nothing to install. Calling update.install here returns a 500,
            # because the update entity has no pending update — attempting it
            # anyway and reporting "install failed" reads like a real problem.
            print(f"\n==> installing\n    already on {tag}, nothing to install")
        else:
            print("\n==> installing")
            entity = find_update_entity(url, token)
            if entity is None:
                print("    no HACS update entity found for this repository;")
                print("    install from the HACS UI instead")
            else:
                print(f"    {entity}")
                try:
                    rest_service(url, token, "update", "install", entity_id=entity)
                    print("    requested")
                    installed_now = True
                except urllib.error.HTTPError as err:
                    print(f"    install failed ({err.code}); use the HACS UI")

        after_url, after_tag = before_url, before_tag
        if installed_now:
            for _ in range(10):
                time.sleep(2)
                after_url, after_tag = resource_tag(ha)
                if after_tag and after_tag != before_tag:
                    break

        print("\n==> cache")
        print(f"    resource : {after_url or '(none)'}")
        if already_installed:
            print(f"    cache tag: {after_tag or '(none)'} (unchanged — nothing "
                  "was installed)")
            print(f"    Home Assistant is already serving {tag}.")
        elif after_tag and after_tag != before_tag:
            print(f"    cache tag: {before_tag or '(none)'} -> {after_tag}")
            print("    changed, so browsers will refetch the file")
        else:
            print(f"    cache tag: {before_tag or '(none)'} -> "
                  f"{after_tag or '(none)'}")
            print("    UNCHANGED — browsers will keep serving the cached card.")
            print("    If the card is loaded from a manually added resource or")
            print("    from www/ rather than HACS, nothing rewrites the URL and")
            print("    the cache has to be busted by hand.")

        if args.reload_browsers:
            print("\n==> reloading open dashboards (browser_mod)")
            try:
                rest_service(url, token, "browser_mod", "refresh")
                print("    done")
            except urllib.error.HTTPError as err:
                print(f"    browser_mod.refresh failed ({err.code})")

    print("\nHome Assistant does not need restarting for a card.")
    print("To see the new version:")
    print("  • browser: hard reload (Cmd/Ctrl+Shift+R)")
    print("  • Companion app: Settings -> Companion app -> Reset frontend cache")
    return 0


if __name__ == "__main__":
    sys.exit(main())
