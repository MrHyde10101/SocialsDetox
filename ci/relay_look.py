#!/usr/bin/env python3
"""What reached the relay lately, from Cloudflare's own counts (the "Relay look" workflow, by hand).

Times, counts and results only: the phone's token is part of the address, so no address is printed.
"""
import datetime
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import relay  # noqa: E402

QUERY = """query($acc: string, $from: string, $to: string, $name: string) { viewer { accounts(filter: {accountTag: $acc}) {
  workersInvocationsAdaptive(limit: 500, filter: {scriptName: $name, datetime_geq: $from, datetime_leq: $to}) {
    sum { requests errors subrequests } dimensions { datetime status } } } } }"""


def main():
    token = relay.clean_token(os.environ["CLOUDFLARE_API_TOKEN"])
    acc = relay.account(token)
    now = datetime.datetime.now(datetime.timezone.utc)
    hours = float(os.environ.get("HOURS") or 6)
    stamp = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")
    st, r = relay.call(token, "POST", "/graphql", {"query": QUERY, "variables": {
        "acc": acc, "name": relay.NAME, "from": stamp(now - datetime.timedelta(hours=hours)), "to": stamp(now)}})
    if r.get("errors"):
        print(f"counts: HTTP {st}: " + "; ".join(str(e.get("message")) for e in r["errors"]).replace(acc, "<account>"))
    else:
        rows = r["data"]["viewer"]["accounts"][0]["workersInvocationsAdaptive"] if r.get("data") else []
        # subrequests = calls to Apple: 0 for a look at the front page, 1 or more for a notification
        print(f"counts, last {hours:g} h ({len(rows)} rows), now {stamp(now)}:")
        for row in sorted(rows, key=lambda x: x["dimensions"]["datetime"]):
            s = row["sum"]
            print(f"  {row['dimensions']['datetime']} {row['dimensions']['status']}: {s['requests']} calls, {s['subrequests']} to Apple, {s['errors']} errors")


if __name__ == "__main__":
    main()
