"""Isolated release-rush, recovery, gate and conformance probes for the Phase 5 review."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import csv
from datetime import datetime
from http.client import HTTPSConnection
import json
from math import ceil
from pathlib import Path
from threading import Barrier
from time import monotonic, perf_counter, sleep
from urllib.parse import urlsplit
from uuid import uuid4
import xml.etree.ElementTree as xml

from phase1 import DATABASE_TABLES, ROOT, broker, check, compose, mysql
from phase2 import Client, category, fixtures, hold, mail_received, registered, remaining, until
from phase3 import find_ticket, gate_request, payment_attempt, scan_body, simulate, state


def percentiles(samples):
    ordered = sorted(samples)
    return tuple(round(ordered[ceil(len(ordered) * p) - 1], 3) for p in (.95, .99, 1))


def write_csv(directory, name, header, rows):
    with (directory / name).open("w", encoding="utf-8", newline="") as stream:
        output = csv.writer(stream)
        output.writerow(header)
        output.writerows(rows)


def static_boundaries():
    modules = {"platform", *DATABASE_TABLES}
    for owner in modules:
        service = ROOT / "services" / owner
        dependencies = xml.parse(service / "pom.xml").getroot().findall(
            "./{*}dependencies/{*}dependency")
        internal = {dependency.findtext("{*}artifactId") for dependency in dependencies
                    if dependency.findtext("{*}groupId") == "eg.fanzone"}
        check(internal <= ({"platform"} if owner != "platform" else set()),
              f"{owner} has a forbidden build dependency: {internal}")
        for path in (service / "src" / "main" / "java").rglob("*.java"):
            source = path.read_text(encoding="utf-8")
            for module in modules - {owner, "platform"}:
                check(f"eg.fanzone.{module}." not in source, f"Cross-service source reference in {path.name}")
    print("PASS  Six Maven modules have no forbidden code dependency, including the shared infrastructure module.")


def boundaries(_client, _admin, _directory):
    static_boundaries()
    pairs = [(owner, foreign) for owner in DATABASE_TABLES for foreign in DATABASE_TABLES if owner != foreign]

    def deny(pair):
        owner, foreign = pair
        table = f"{foreign}_db.{DATABASE_TABLES[foreign]}"
        for statement in (f"SELECT COUNT(*) FROM {table}", f"UPDATE {table} SET id=id WHERE 1=0"):
            reply = mysql(owner, statement, False)
            check(reply.returncode != 0 and "denied" in reply.stderr.lower(), f"{owner} can access {table}")

    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(deny, pairs))
    for owner in DATABASE_TABLES:
        own = mysql(owner, "SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE "
                    "WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_SCHEMA<>TABLE_SCHEMA").stdout.strip()
        check(own == "0", f"{owner} has a cross-schema foreign key.")
    print("PASS  All 20 foreign-schema reads and 20 zero-row updates were denied. No cross-schema foreign keys found.")


def ready(client, service):
    def probe():
        try:
            return client.get("/health/" + service)["status"] == "UP"
        except (OSError, AssertionError, ValueError):
            return False

    until(probe, f"{service} failed to recover", seconds=60)


def rush(client, admin, directory):
    endpoint = urlsplit(client.site)
    tag = uuid4().hex[:8]
    fixture, _ = fixtures(client, admin, "rush-" + tag)
    with ThreadPoolExecutor(max_workers=10) as pool:
        fans = list(pool.map(lambda i: registered(client, f"r5-{tag}-{i}", f"Release fan {i}"), range(200)))
    accepted_by_stage = []
    observations = []
    for users, stock in ((2, 1), (20, 1), (100, 25), (200, 50)):
        match, _ = fixture(f"Hot category {users}")
        stand, _ = category(client, admin, match, capacity=stock)
        barrier = Barrier(users)

        def attempt(fan):
            headers = {"Authorization": "Bearer " + fan["token"], "Content-Type": "application/json"}
            payload = json.dumps({"categoryId": stand, "holderIds": [fan["user"]["id"]]}).encode()
            with closing(HTTPSConnection(endpoint.hostname, endpoint.port, timeout=25, context=client.tls)) as link:
                link.connect()
                barrier.wait(timeout=30)
                start = perf_counter()
                link.request("POST", "/api/v1/reservations", payload, headers)
                reply = link.getresponse()
                data = json.loads(reply.read())
                elapsed = (perf_counter() - start) * 1000
                return elapsed, reply.status, data, fan["token"]

        with ThreadPoolExecutor(max_workers=users) as executor:
            results = list(executor.map(attempt, fans[:users]))
        observations.extend((users, stock, index, round(ms, 3), status, body.get("code", "HELD"))
                            for index, (ms, status, body, _) in enumerate(results, 1))
        write_csv(directory, "qas-01-requests.csv", ("clients", "stock", "request", "ms", "status", "result"), observations)
        accepted = [(item[2]["reservationId"], item[3]) for item in results if item[1] == 201]
        sold = sum(status == 409 and data.get("code") == "SOLD_OUT" for _, status, data, _ in results)
        errors = sum(status >= 500 for _, status, _, _ in results)
        p95, p99, maximum = percentiles([item[0] for item in results])
        print(f"QAS-01 {users} clients / {stock} tickets: {len(accepted)} held, {sold} sold out, {errors} 5xx, "
              f"p95={p95} ms p99={p99} ms max={maximum} ms")
        check(len(accepted) == stock and sold == users - stock and errors == 0 and
              remaining(client, match, stand) == 0, "Release-rush stock or API outcomes diverged")
        accepted_by_stage.append((stand, match, accepted))

    start = perf_counter()
    compose("restart", "booking")
    ready(client, "booking")
    recovery = perf_counter() - start
    for stand, match, accepted in accepted_by_stage:
        for reservation, token in accepted:
            check(client.get("/reservations/" + reservation, token)["status"] == "HELD", "Accepted hold disappeared")
        sql = f"SELECT COUNT(*) FROM reservation WHERE category_id='{stand}' AND status='HELD'"
        count = int(mysql("booking", sql).stdout)
        allocations = int(mysql("booking", f"SELECT COUNT(*) FROM holder_allocation WHERE match_id='{match}'").stdout)
        check(count == allocations == len(accepted) and remaining(client, match, stand) == 0,
              "Inventory, holds and allocations did not survive restart together")
    print(f"PASS  {sum(len(items) for _, _, items in accepted_by_stage)} accepted holds and allocations survived "
          f"Booking restart. Its readiness returned in {recovery:.3f} s.")


def outage(client, admin, directory):
    tag = uuid4().hex[:8]
    fixture, _ = fixtures(client, admin, "outage-" + tag)
    buyer = registered(client, "outage-" + tag, "Outage fan")
    token = buyer["token"]
    payments = [payment_attempt(client, admin, buyer, fixture, f"Gateway order {i}") for i in range(5)]
    fan_hold = [category(client, admin, fixture(f"Available hold {i}")[0], capacity=3)[0] for i in range(20)]
    rows = []
    client.post("/payments/gateway", {"available": True}, admin)
    try:
        with ThreadPoolExecutor(max_workers=3) as workers:
            list(workers.map(lambda row: simulate(client, token, row[3], "PENDING"), payments[:3]))
        start = monotonic()
        client.post("/payments/gateway", {"available": False}, admin)
        for _, _, reservation, payment in payments:
            state(client, token, "payments", payment, "UNKNOWN")
            extended = state(client, token, "reservations", reservation["reservationId"], "PAYMENT_UNKNOWN")
            delta = datetime.fromisoformat(extended["expiresAt"].replace("Z", "+00:00")) - datetime.fromisoformat(
                reservation["expiresAt"].replace("Z", "+00:00"))
            check(delta.total_seconds() == 900, "The unknown payment did not get the 900-second extension")
        detection = monotonic() - start
        refusal = simulate(client, token, payments[-1][3], "SUCCEEDED", 503)
        check(refusal["code"] == "GATEWAY_UNAVAILABLE", "Gateway sent a new payment during the outage")

        def record(operation, action):
            began = perf_counter()
            outcome = "SUCCESS"
            try:
                action()
            except (OSError, AssertionError, ValueError) as error:
                outcome = type(error).__name__
            rows.append((operation, round(monotonic() - start, 3), round((perf_counter() - began) * 1000, 3), outcome))

        for i in range(60):
            for _ in range(5):
                record("browse", lambda: client.get("/matches"))
            if i % 3 == 0:
                record("hold", lambda: hold(client, token, fan_hold[i // 3], [buyer["user"]["id"]]))
            sleep(max(0, start + i + 1 - monotonic()))

        restore = monotonic()
        client.post("/payments/gateway", {"available": True}, admin)
        receipts = []
        for sequence, (match, stand, reservation, payment) in enumerate(payments, 1):
            hold_id = reservation["reservationId"]
            if sequence <= 3:
                state(client, token, "reservations", hold_id, "CONFIRMED")
                state(client, token, "payments", payment, "SUCCEEDED")
                elapsed = monotonic() - restore
                check(remaining(client, match, stand) == 2, "Successful checkout released its stock")
                check(mysql("payment", f"SELECT COUNT(*) FROM gateway_receipt WHERE payment_id='{payment}'").stdout.strip() == "0",
                      "The pending scenario should reconcile without a callback receipt")
                receipts.append((sequence, "captured and confirmed", round(elapsed, 3)))
            else:
                state(client, token, "payments", payment, "PENDING")
                resumed = monotonic() - restore
                simulate(client, token, payment, "FAILED")
                state(client, token, "reservations", hold_id, "PAYMENT_FAILED")
                state(client, token, "payments", payment, "FAILED")
                check(remaining(client, match, stand) == 3 and find_ticket(client, token, hold_id) is None,
                      "Declined recovery attempt left an allocation or ticket")
                receipts.append((sequence, "unpaid session available", round(resumed, 3)))
        write_csv(directory, "qas-02-degraded-requests.csv", ("operation", "outage_seconds", "ms", "outcome"), rows)
        write_csv(directory, "qas-02-reconciliation.csv", ("order", "result", "seconds_after_restore"), receipts)
        ok = sum(row[-1] == "SUCCESS" for row in rows)
        print(f"QAS-02: {restore - start:.3f} s injected outage; all five detected and extended within {detection:.3f} s; "
              f"{ok}/{len(rows)} browse/hold requests successful. 3 captured orders and 2 unpaid sessions reconciled.")
        print(f"QAS-02 last captured order confirmed in {max(row[2] for row in receipts[:3]):.3f} s and last unpaid "
              f"session ready by {max(row[2] for row in receipts[3:]):.3f} s after restore. Zero mismatched terminal orders.")
        check(ok == len(rows), "Degraded-mode browsing or booking failed")
    finally:
        client.post("/payments/gateway", {"available": True}, admin)


def gates(client, admin, directory):
    tag = uuid4().hex[:8]
    buyer = registered(client, "gate-" + tag, "Gate fan")
    fixture, _ = fixtures(client, admin, "gate-" + tag)
    match, _, reservation, payment = payment_attempt(client, admin, buyer, fixture, "QR matrix")
    simulate(client, buyer["token"], payment, "SUCCEEDED")
    ticket = until(lambda: find_ticket(client, buyer["token"], reservation["reservationId"]), "No issued QR for the gate trial")
    original = ticket["qrToken"]
    accepted = gate_request(client, "a", "scan-results", scan_body(original, match))
    check(accepted["outcome"] == "ACCEPTED", "The valid QR failed its positive control")

    def test(index):
        gate = "a" if index % 2 else "b"
        kind = ("INVALID", "ALTERED", "REUSED")[index % 3]
        candidate = original
        if kind == "INVALID":
            candidate = "invalid-" + uuid4().hex
        elif kind == "ALTERED":
            prefix, _, signature = original.rpartition(".")
            offset = (index * 17) % (len(signature) - 1)
            changed = "B" if signature[offset] == "A" else "A"
            candidate = prefix + "." + signature[:offset] + changed + signature[offset + 1:]
        scan = scan_body(candidate, match)
        start = perf_counter()
        outcome = gate_request(client, gate, "scan-results", scan)["outcome"]
        return scan["scanId"], gate, kind, outcome, round((perf_counter() - start) * 1000, 3)

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(test, range(3000)))
    write_csv(directory, "qas-03-scans.csv", ("scan", "gate", "expected", "result", "ipv4_https_ms"), results)
    known = {scan: ("gate-" + gate, result) for scan, gate, _, result, _ in results}
    ids = list(known)
    logged = 0
    for i in range(0, len(ids), 150):
        group = ",".join("'" + scan + "'" for scan in ids[i:i + 150])
        db = mysql("ticketing", f"SELECT scan_id,gate_id,outcome,received_at FROM scan_record WHERE scan_id IN ({group})")
        for line in db.stdout.splitlines():
            scan, gate, outcome, received = line.split("\t")
            check(known[scan] == (gate, outcome) and received != "NULL", "A gate audit record did not match its request")
            logged += 1
    counts = Counter(expected for _, _, expected, actual, _ in results if expected == actual)
    p95, p99, maximum = percentiles([row[-1] for row in results])
    print(f"QAS-03 3000 online IPv4 HTTPS probes: {dict(counts)}, {logged} matching audit rows, "
          f"p95={p95} ms p99={p99} ms max={maximum} ms, {sum(r[-1] >= 1000 for r in results)} at or above 1 s")
    check(sum(counts.values()) == logged == len(results), "A scan outcome or audit row diverged")
    check(gate_request(client, "a", "audit")["staffAlert"], "Repeated rejections did not set the staff alert")

    # Keep this route separate from the IPv4 sample, which bypasses the Windows localhost fallback.
    client.site = client.site.replace("127.0.0.1", "localhost")
    cold = []
    for i in range(6):
        started = perf_counter()
        check(gate_request(client, "a", "scan-results", scan_body(f"cold-qr-{i}", match))["outcome"] == "INVALID",
              "The cold localhost sample returned the wrong outcome")
        cold.append(round((perf_counter() - started) * 1000, 3))
    write_csv(directory, "qas-03-cold-localhost.csv", ("request", "ms"), enumerate(cold, 1))
    print(f"QAS-03 6 cold localhost HTTPS rejections: max={max(cold)} ms, {sum(ms >= 1000 for ms in cold)} at or above 1 s")


def restart(client, admin, _directory):
    tag = uuid4().hex[:8]
    fixture, _ = fixtures(client, admin, "restart-" + tag)
    buyer = registered(client, "restart-" + tag, "Restart fan")
    _, _, reservation, payment = payment_attempt(client, admin, buyer, fixture, "Durable delivery")
    hold_id = reservation["reservationId"]
    queue = "queues/%2F/fanzone.ticketing"
    compose("stop", "ticketing")
    try:
        simulate(client, buyer["token"], payment, "SUCCEEDED")
        state(client, buyer["token"], "reservations", hold_id, "CONFIRMED")
        until(lambda: broker("GET", queue).get("messages_ready", 0) == 1, "Expected one queued confirmed event", seconds=20)
        start = perf_counter()
        compose("restart", "rabbitmq")

        def retained():
            try:
                return broker("GET", queue).get("messages_ready", 0) == 1
            except RuntimeError:
                return False

        until(retained, "The durable event was unavailable after RabbitMQ restart", seconds=45)
        print(f"PASS  Queued booking confirmation remained available after broker restart in {perf_counter() - start:.3f} s.")
    finally:
        compose("start", "ticketing")
    ready(client, "ticketing")
    ticket = until(lambda: find_ticket(client, buyer["token"], hold_id), "Ticket was lost across consumer restart")
    mail_received(client, buyer["user"]["email"], ticket["id"])
    check(mysql("ticketing", f"SELECT COUNT(*) FROM ticket_detail WHERE reservation_id='{hold_id}'").stdout.strip() == "1",
          "Consumer restart issued an unexpected number of tickets")
    print("PASS  Restarted Ticketing consumed the retained RabbitMQ event, issued one ticket and delivered its email.")


def main():
    checks = {"boundaries": boundaries, "rush": rush, "outage": outage, "gates": gates, "restart": restart}
    parser = argparse.ArgumentParser()
    parser.add_argument("probe", choices=checks)
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    client = Client()
    admin = client.login("admin@fanzone.test")["token"]
    args.evidence.mkdir(parents=True, exist_ok=True)
    checks[args.probe](client, admin, args.evidence)


if __name__ == "__main__":
    main()
