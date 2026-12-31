#!/usr/bin/env python3
"""Whether a new build is due: "due=yes" when the last good TestFlight build is DAYS old or more
(or there is none). For the "Fresh build" workflow.

Usage: fresh.py <runs.json>   (GitHub's answer for the workflow's latest successful run)
"""
import datetime
import json
import sys

DAYS = 13   # looked at once a week: a build every two weeks


def due(answer, now):
    runs = answer.get("workflow_runs")
    if runs is None:
        raise SystemExit("not an answer about runs")   # never a build over an answer that can't be read
    if not runs:
        return True, "no build yet"
    made = max(datetime.datetime.fromisoformat(r["created_at"].replace("Z", "+00:00")) for r in runs)
    days = (now - made).total_seconds() / 86400
    return days >= DAYS, f"the last good build is {days:.1f} days old"


if __name__ == "__main__":
    yes, why = due(json.load(open(sys.argv[1])), datetime.datetime.now(datetime.timezone.utc))
    print(f"due={'yes' if yes else 'no'}")
    print(f"why={why}")
