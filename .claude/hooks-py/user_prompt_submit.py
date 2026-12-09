#!/usr/bin/env python3
"""UserPromptSubmit hook — injects repository context and mentioned files.

Goal: Claude should not need to run `git status` or read canon_research_index
at the start of every turn. The most relevant facts (branch, uncommitted
files, canon index status, the dependency window's state, active plan, @layer
of files mentioned in the prompt) are injected as `additionalContext` and reach
the model's reasoning before its first answer.

This hook never blocks; on error it logs and exits 0 so the user is not
stopped.
"""

import json
import os
import re
import stat
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _common import (  # noqa: E402
    LOG_PATH,
    PROJECT_ROOT,
    canon_index_path,
    canon_index_staleness,
    canon_research_index_path,
    current_branch,
    main_repository_root,
    now_utc,
    parse_synthesized_at,
    read_canon_index,
)

HOOK_NAME = "user-prompt-submit"
# Real plans live in ~/.claude/plans/*.md (Plan Mode writes them).
# A plan is "active" when this session touched it: the reference appears in
# the transcript as the file_path of a Read/Edit/Write (same pattern as the
# plan mode guard). Only the tail of the transcript is read.
PLAN_FILE_REF_RE = re.compile(r'"file_path"\s*:\s*"([^"]*\.claude/plans/[^"]*\.md)"')
TRANSCRIPT_TAIL_BYTES = 5 * 1024 * 1024
GIT_TIMEOUT_SEC = 2
MAX_FILES_FROM_PROMPT = 5

FILE_PATH_RE = re.compile(
    r"[a-zA-Z0-9_\-/.]+\.(?:ts|tsx|js|jsx|py|md|json|yml|yaml|sql|prisma)\b"
)
LAYER_RE = re.compile(r"@layer\s+(\w+)")

# The state `node scripts/testing/red-check.mjs` leaves after a local run, under
# the main worktree's root, shared by every linked worktree. Its text reaches the
# model's context on every prompt, so each field is checked against the form the
# red check writes, and a field of any other form makes the whole line stale
# instead of reaching the context: no text of the file is printed as it is.
DEPENDENCY_WINDOW_STATE = Path(".claude") / "state" / "dependency-window.json"
DEPENDENCY_WINDOW_KEYS = frozenset(
    {"version", "measuredAt", "head", "onMain", "red", "unmeasured", "lastWindow", "held", "oldestLag", "dependabot"}
)
# A file far larger than any state the red check writes, or than the population,
# is refused unread: the hook runs before every answer.
DEPENDENCY_WINDOW_MAX_BYTES = 65536
# The packages the red check measures, read from the main worktree: the one set
# a lag's name may come from, since the form of an npm name admits a sentence.
TOOLCHAIN_POPULATION = Path("scripts") / "testing" / "toolchain-population.json"
TOOLCHAIN_POPULATION_MAX_BYTES = 262144
# A pull request number of GitHub's has nine digits at most for years to come; the
# red check refuses a listing that fills its page of 100, so it writes at most 99;
# the line names the first ten and counts the rest.
PULL_NUMBER_MAX = 999_999_999
DEPENDABOT_OPEN_MAX = 99
DEPENDABOT_LISTED = 10
# A day: an advisory or a budget can turn a gate within one, and the check is
# owed before any pending pull request.
DEPENDENCY_WINDOW_FRESH = timedelta(hours=24)
CLOCK_GATES = ("audit", "holds", "watchlist", "dedupe", "window")
DEPENDABOT_UNREAD = frozenset({"gh-failed", "not-json", "not-a-list", "full-page", "no-number", "no-author"})
# `Date.prototype.toISOString`, the one form the red check and the holds gate write,
# in ASCII digits: a `\d` class would also take the digits of other scripts.
ISO_INSTANT_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")
UTC_DAY_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
COMMIT_RE = re.compile(r"[0-9a-f]{40}(?:[0-9a-f]{24})?")
PACKAGE_NAME_RE = re.compile(r"(?:@[a-z0-9._-]+/)?[a-z0-9._-]+")
PACKAGE_NAME_LIMIT = 214
BUDGET_DAYS = 30


def log(message: str) -> None:
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().isoformat()
    with LOG_PATH.open("a") as f:
        f.write(f"[{timestamp}] [{HOOK_NAME}] {message}\n")


def run(args: list[str], default: str = "") -> str:
    try:
        result = subprocess.run(
            args,
            cwd=PROJECT_ROOT,
            capture_output=True,
            text=True,
            timeout=GIT_TIMEOUT_SEC,
            check=True,
        )
        # rstrip, not strip: in `git status --porcelain` the leading space of
        # the FIRST line is the X column (" M" = unstaged); strip() would eat it
        # and that file would be counted as staged.
        return result.stdout.rstrip()
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, FileNotFoundError):
        return default


def status_counts() -> dict[str, int]:
    out = run(["git", "status", "--porcelain"])
    counts = {"staged": 0, "unstaged": 0, "untracked": 0}
    if not out:
        return counts
    for line in out.split("\n"):
        if len(line) < 2:
            continue
        x, y = line[0], line[1]
        if x == "?" and y == "?":
            counts["untracked"] += 1
            continue
        if x == "!" and y == "!":
            continue
        if x not in (" ", "?"):
            counts["staged"] += 1
        if y not in (" ", "?"):
            counts["unstaged"] += 1
    return counts


def ahead_behind(branch: str) -> str:
    out = run(
        ["git", "rev-list", "--left-right", "--count", f"origin/{branch}...HEAD"]
    )
    if not out:
        return "n/a"
    parts = out.split()
    if len(parts) == 2:
        return f"{parts[1]}/{parts[0]}"
    return "n/a"


def canon_index_line() -> str:
    """The canon index status as one line, on every prompt.

    `current (<n> entries, synthesized <date>)`, `STALE — <reason>` (the reason
    comes from `canon_index_staleness`, the same one pre_edit_canon uses) or
    `MISSING <path>` for the JSON or its source. One read of the JSON and no
    subprocess: it runs before every answer.
    """
    try:
        index_path, source_path = canon_index_path(), canon_research_index_path()
        for path in (index_path, source_path):
            if not path.exists():
                return f"canon_index: MISSING {path}"
        index, error = read_canon_index(index_path)
        reason = error or canon_index_staleness(index_path, source_path, index=index)
        if reason:
            return f"canon_index: STALE — {reason}"
        # No reason means `synthesizedAt` parsed, and read_canon_index guarantees `entries` is a dict.
        synthesized = parse_synthesized_at(index)
        return f"canon_index: current ({len(index['entries'])} entries, synthesized {synthesized.date().isoformat()})"
    except Exception as e:
        # Also absorbs path-resolution faults (canon_index_path() resolves the home
        # directory and runs git): the prompt line must never crash the hook nor go
        # silent, so the error is logged and the line reads STALE with the error class.
        log(f"ERROR evaluating canon-index: {e!r}")
        return f"canon_index: STALE — status check failed ({type(e).__name__})"


class Unreadable(Exception):
    """A file the line reads in a form its writer never gives it. Its message is
    a fixed reason that names the field or the file, never their text."""


def _read_regular_file(path: Path, limit: int) -> bytes:
    """At most `limit` bytes of `path`, read only when the descriptor it opens
    is a regular file. It opens without blocking and judges the descriptor, not
    the path, so a FIFO, a device or a directory there, or a link to one, is
    refused and never holds the hook. FileNotFoundError when nothing is there."""
    descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOCTTY", 0))
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise Unreadable("not a regular file")
        chunks: list[bytes] = []
        size = 0
        while size <= limit:
            chunk = os.read(descriptor, limit + 1 - size)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
    finally:
        os.close(descriptor)
    if size > limit:
        raise Unreadable(f"larger than {limit} bytes")
    return b"".join(chunks)


def read_toolchain_population(path: Path) -> frozenset[str]:
    """The names of the packages the red check measures. Raises Unreadable on
    a file of another form, OSError and ValueError as reading raises them."""
    data = json.loads(_read_regular_file(path, TOOLCHAIN_POPULATION_MAX_BYTES).decode("utf-8"))
    packages = data.get("packages") if isinstance(data, dict) else None
    if (
        not isinstance(packages, list)
        or not packages
        or any(not isinstance(entry, dict) or not isinstance(entry.get("name"), str) for entry in packages)
    ):
        raise Unreadable("no list of named packages")
    return frozenset(entry["name"] for entry in packages)


def _state_instant(value: object, field: str) -> datetime:
    if not isinstance(value, str) or not ISO_INSTANT_RE.fullmatch(value):
        raise Unreadable(f"{field} is no instant")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as e:
        raise Unreadable(f"{field} is no instant") from e


def _state_gates(value: object, field: str) -> list[str]:
    if (
        not isinstance(value, list)
        or any(not isinstance(gate, str) or gate not in CLOCK_GATES for gate in value)
        or len(set(value)) != len(value)
    ):
        raise Unreadable(f"{field} is no list of the five gates")
    return value


def _is_count(value: object) -> bool:
    # `type` and not `isinstance`: JSON's `true` is a bool, and a bool is an int to Python.
    return type(value) is int and value >= 0


def parse_dependency_window_state(raw: bytes, now: datetime, population: frozenset[str]) -> dict:
    """The state file's bytes, every field checked against the form the red
    check writes and the population it measures. Raises Unreadable on a field
    of another form or range, a state of another version or one measured after
    `now`; ValueError (JSONDecodeError, UnicodeDecodeError) as parsing raises it."""
    state = json.loads(raw.decode("utf-8"))
    if not isinstance(state, dict) or set(state) != DEPENDENCY_WINDOW_KEYS:
        raise Unreadable("not the fields of version 1")
    if type(state["version"]) is not int or state["version"] != 1:
        raise Unreadable("another version")
    measured = _state_instant(state["measuredAt"], "measuredAt")
    if measured > now:
        raise Unreadable("measured after now")
    if not isinstance(state["head"], str) or not COMMIT_RE.fullmatch(state["head"]):
        raise Unreadable("head is no commit")
    if not isinstance(state["onMain"], bool):
        raise Unreadable("onMain is no boolean")
    _state_gates(state["red"], "red")
    _state_gates(state["unmeasured"], "unmeasured")
    last = state["lastWindow"]
    if last is not None:
        if not isinstance(last, str) or not UTC_DAY_RE.fullmatch(last):
            raise Unreadable("lastWindow is no day")
        try:
            date.fromisoformat(last)
        except ValueError as e:
            raise Unreadable("lastWindow is no day") from e
    held, lag = state["held"], state["oldestLag"]
    if held is not None and (not _is_count(held) or held > len(population)):
        raise Unreadable("held is no count of the population's lags")
    if lag is not None:
        if held is None:
            raise Unreadable("oldestLag beside no held count")
        if not isinstance(lag, dict) or set(lag) != {"name", "maturedAt"}:
            raise Unreadable("oldestLag is not a name and an instant")
        name = lag["name"]
        if not isinstance(name, str) or len(name) > PACKAGE_NAME_LIMIT or not PACKAGE_NAME_RE.fullmatch(name):
            raise Unreadable("oldestLag.name is no npm package name")
        if name not in population:
            raise Unreadable("oldestLag.name is no package of the population")
        if _state_instant(lag["maturedAt"], "oldestLag.maturedAt") > measured:
            raise Unreadable("oldestLag.maturedAt is after measuredAt")
    dependabot = state["dependabot"]
    if not isinstance(dependabot, dict) or len(dependabot) != 1:
        raise Unreadable("dependabot is neither open nor unread")
    if "open" in dependabot:
        numbers = dependabot["open"]
        if (
            not isinstance(numbers, list)
            or len(numbers) > DEPENDABOT_OPEN_MAX
            or any(type(n) is not int or not 1 <= n <= PULL_NUMBER_MAX for n in numbers)
            or len(set(numbers)) != len(numbers)
        ):
            raise Unreadable("dependabot.open is no list of pull request numbers")
    elif not isinstance(dependabot.get("unread"), str) or dependabot["unread"] not in DEPENDABOT_UNREAD:
        raise Unreadable("dependabot.unread is no word the red check writes")
    return state


def _minute(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def _dependabot_fact(dependabot: dict) -> str:
    if "unread" in dependabot:
        return f"dependabot unread ({dependabot['unread']})"
    numbers = dependabot["open"]
    if not numbers:
        return "dependabot 0 open"
    listed = " ".join(f"#{n}" for n in numbers[:DEPENDABOT_LISTED])
    more = len(numbers) - DEPENDABOT_LISTED
    return f"dependabot {len(numbers)} open ({listed}{f' and {more} more' if more > 0 else ''})"


def dependency_window_line() -> str:
    """What the last local run of `pnpm check:red` measured, as one line, on
    every prompt.

    `last window … · oldest lag <name> <n> d of 30 · <n> held · dependabot …
    · red: … · measured <instant> on <commit>`, the lag's days counted at the
    prompt and at most ten pull requests named; `STALE — measured … (<n> d
    ago), run pnpm check:red · …` when the measurement is more than a day old;
    `MISSING <path> — run pnpm check:red`; `STALE — state unreadable
    (<reason>)` for a file that is not a regular one, of another version, with
    a field of another form or range, or measured after now; or `STALE —
    population unreadable (<reason>)` when the population a lag's name is
    checked against cannot be read. Two bounded reads and no network: it runs
    before every answer.
    """
    try:
        root = main_repository_root()
        path = root / DEPENDENCY_WINDOW_STATE
        try:
            raw = _read_regular_file(path, DEPENDENCY_WINDOW_MAX_BYTES)
        except FileNotFoundError:
            return f"dependency_window: MISSING {path} — run pnpm check:red"
        except Unreadable as e:
            return f"dependency_window: STALE — state unreadable ({e})"
        except OSError as e:
            return f"dependency_window: STALE — state unreadable ({type(e).__name__})"
        try:
            population = read_toolchain_population(root / TOOLCHAIN_POPULATION)
        except Unreadable as e:
            return f"dependency_window: STALE — population unreadable ({e})"
        except (OSError, ValueError) as e:
            return f"dependency_window: STALE — population unreadable ({type(e).__name__})"
        now = now_utc()
        try:
            state = parse_dependency_window_state(raw, now, population)
        except Unreadable as e:
            return f"dependency_window: STALE — state unreadable ({e})"
        except ValueError as e:
            return f"dependency_window: STALE — state unreadable ({type(e).__name__})"
        facts = [f"last window {state['lastWindow'] or 'none'}"]
        if state["held"] is None:
            facts.append("lags unmeasured")
        else:
            lag = state["oldestLag"]
            if lag is None:
                facts.append("oldest lag none")
            else:
                days = (now - _state_instant(lag["maturedAt"], "oldestLag.maturedAt")) // timedelta(days=1)
                facts.append(f"oldest lag {lag['name']} {days} d of {BUDGET_DAYS}")
            facts.append(f"{state['held']} held")
        facts.append(_dependabot_fact(state["dependabot"]))
        facts.append(f"red: {', '.join(state['red']) or 'none'}")
        if state["unmeasured"]:
            facts.append(f"unmeasured: {', '.join(state['unmeasured'])}")
        where = f"on {state['head'][:7]}{'' if state['onMain'] else ' (not origin/main)'}"
        measured = _state_instant(state["measuredAt"], "measuredAt")
        age = now - measured
        if age > DEPENDENCY_WINDOW_FRESH:
            stale = f"measured {_minute(measured)} ({age.days} d ago), run pnpm check:red"
            return f"dependency_window: STALE — {stale} · " + " · ".join([*facts, where])
        return "dependency_window: " + " · ".join([*facts, f"measured {_minute(measured)} {where}"])
    except Exception as e:
        # The line never crashes the hook nor goes silent: the error is logged
        # and the line names its class.
        log(f"ERROR evaluating dependency-window: {e!r}")
        return f"dependency_window: STALE — status check failed ({type(e).__name__})"


def find_active_plan(transcript_path: str) -> Path | None:
    """The last plan under ~/.claude/plans that THIS session read or edited.

    Read from the transcript — the same signal pre_edit_planmode_guard uses —
    instead of an mtime with a 24 h window: a `touch`, or an editor that
    preserves it, moves the mtime, and a fixed window turned an old plan into
    "active" or hid a freshly written one. No transcript, no plan.
    """
    if not transcript_path:
        return None
    try:
        path = Path(transcript_path)
        size = path.stat().st_size
        with path.open("rb") as handle:
            handle.seek(max(0, size - TRANSCRIPT_TAIL_BYTES))
            tail = handle.read().decode("utf-8", errors="replace")
    except OSError:
        return None
    refs = PLAN_FILE_REF_RE.findall(tail)
    if not refs:
        return None
    plan = Path(refs[-1])
    # Referenced and deleted afterwards: no active plan, rather than a phantom one.
    return plan if plan.exists() else None


def extract_layer(path: Path) -> str | None:
    try:
        with path.open("r") as f:
            head = f.read(2000)
    except OSError:
        return None
    m = LAYER_RE.search(head)
    if m:
        return m.group(1)
    return None


def find_files_in_prompt(prompt: str) -> list[str]:
    if not prompt:
        return []
    paths_raw = FILE_PATH_RE.findall(prompt)
    out: list[str] = []
    seen: set[str] = set()
    for p in paths_raw:
        if p in seen:
            continue
        seen.add(p)
        # Prompt paths are relative to the repository root, not to the process cwd.
        path = Path(p) if Path(p).is_absolute() else PROJECT_ROOT / p
        if not path.exists() or path.is_dir():
            continue
        layer = extract_layer(path)
        suffix = f", @layer {layer}" if layer else ""
        out.append(f"- {p} (existing{suffix})")
        if len(out) >= MAX_FILES_FROM_PROMPT:
            break
    return out


def build_context(prompt: str, transcript_path: str) -> str:
    branch = current_branch(PROJECT_ROOT)
    counts = status_counts()
    ab = ahead_behind(branch)
    active_plan = find_active_plan(transcript_path)
    files = find_files_in_prompt(prompt)

    lines = [
        f"branch: {branch or '(no branch)'}",
        f"uncommitted: {counts['staged']} staged, {counts['unstaged']} unstaged, {counts['untracked']} untracked",
        f"ahead/behind: {ab}",
        canon_index_line(),
        dependency_window_line(),
    ]
    if active_plan:
        lines.append(f"active_plan: {active_plan.name} (read or edited in this session)")
    else:
        lines.append("active_plan: none")
    if files:
        lines.append("")
        lines.append("Files mentioned in prompt:")
        lines.extend(files)
    return "\n".join(lines)


def main() -> None:
    raw = sys.stdin.read()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as e:
        log(f"ERROR: invalid JSON: {e}")
        sys.exit(0)

    prompt = data.get("prompt") or data.get("user_prompt") or ""
    log(f"invoked: prompt_chars={len(prompt)}, keys={list(data.keys())}")

    try:
        ctx = build_context(prompt, data.get("transcript_path", ""))
    except Exception as e:
        log(f"ERROR building context: {e}")
        sys.exit(0)

    output = {
        "hookSpecificOutput": {
            "hookEventName": "UserPromptSubmit",
            "additionalContext": ctx,
        }
    }
    print(json.dumps(output))
    log(f"context injected ({len(ctx)} chars)")
    sys.exit(0)


if __name__ == "__main__":
    main()
