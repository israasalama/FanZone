"""Phase 3 integration and preliminary local QAS-02/QAS-03 evidence."""

from base64 import b64decode
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from http.client import HTTPSConnection
from threading import Barrier
import json
from time import perf_counter, sleep
from uuid import UUID, uuid4
from urllib.parse import urlsplit

from phase1 import broker, check, mysql
from phase2 import Client, category, fixtures, hide_fixtures, hold, mail_received, registered, remaining, until


def scalar(service, sql):
    return mysql(service, sql).stdout.strip()


def state(client, token, resource, identifier, expected):
    return until(lambda: match_state(client.get(f"/{resource}/{identifier}", token), expected),
                 f"{resource}/{identifier} did not reach {expected}", seconds=20)


def match_state(data, expected):
    return data if data["status"] == expected else None


def checkout(client, token, reservation):
    data = client.post("/checkout", {"reservationId": reservation}, token)
    check(data["paymentId"] and data["paymentUrl"].endswith(data["paymentId"]), "Checkout link is missing")
    return data["paymentId"]


def simulate(client, token, payment, scenario, expect=200):
    return client.post(f"/payments/{payment}/simulate", {"scenario": scenario}, token, expect)


def find_ticket(client, token, reservation):
    return next((item for item in client.get("/tickets/me", token)["tickets"] if item["reservationId"] == reservation), None)


def real_event(service, event_type, field, identifier):
    identifier = str(UUID(identifier))
    raw = scalar(service, f"""
        SELECT JSON_OBJECT('eventId',event_id,'eventType',event_type,'version',1,
          'occurredAt',DATE_FORMAT(occurred_at,'%Y-%m-%dT%H:%i:%s.%fZ'),'correlationId',correlation_id,
          'producer','{service}','payload',payload) FROM outbox_event
        WHERE event_type='{event_type}' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.{field}'))='{identifier}'
        LIMIT 1
        """)
    return json.loads(raw)


def replay(topic, envelope):
    result = broker("POST", "exchanges/%2F/fanzone.events/publish", {
        "properties": {"delivery_mode": 2}, "routing_key": topic,
        "payload": json.dumps(envelope), "payload_encoding": "string",
    })
    check(result["routed"], f"Replay did not reach a queue for {topic}")


def retry_policy():
    queue = "queues/%2F/fanzone.ticketing.dead"
    check(broker("GET", queue)["messages"] == 0, "The retry probe needs an empty ticketing dead-letter queue.")
    probe = str(uuid4())
    replay("booking.confirmed", {"eventId": probe, "eventType": "BookingConfirmed", "version": 0,
                                 "producer": "booking", "correlationId": "phase3-retry-probe", "payload": {}})
    read = {"count": 1, "ackmode": "ack_requeue_true", "encoding": "auto", "truncate": 4096}
    items = until(lambda: broker("POST", queue + "/get", read), "Malformed test event never reached the dead-letter queue",
                  seconds=20)
    item = items[0]
    check(json.loads(item["payload"])["eventId"] == probe and item["properties"]["headers"]["retryCount"] == 3,
          "The dead-letter delivery did not record the three retries for this probe")
    broker("POST", queue + "/get", dict(read, ackmode="ack_requeue_false"))
    print("PASS  A malformed test event was retried three times and reached the real Ticketing dead-letter queue")


def gate_token(client):
    if not getattr(client, "gate_worker_token", None):
        client.gate_worker_token = client.login("gate@fanzone.test", "987654321")["token"]
    return client.gate_worker_token


def gate_request(client, gate, path, body=None, expected=200):
    return client.request("/gate/" + path, "GET" if body is None else "POST", body, gate_token(client), expected,
                          extra={"X-Gate-ID": "gate-" + gate, "X-Gate-Key": {"a": "0000", "b": "1111"}[gate]})[1]


def scan_body(ticket, match, offline=False, local=None):
    body = {"scanId": str(uuid4()), "ticketToken": ticket, "matchId": match, "offline": offline}
    if offline:
        body["localOutcome"] = local or "ACCEPTED"
    return body


def timed_warm_scan(client, body, outcome):
    endpoint = urlsplit(client.site)
    headers = {"X-Gate-ID": "gate-b", "X-Gate-Key": "1111", "Content-Type": "application/json"}
    headers["Authorization"] = "Bearer " + gate_token(client)
    payload = json.dumps(body).encode()
    with closing(HTTPSConnection(endpoint.hostname, endpoint.port, timeout=15, context=client.tls)) as channel:
        channel.connect()
        started = perf_counter()
        channel.request("POST", "/api/v1/gate/scan-results", payload, headers)
        response = channel.getresponse()
        data = response.read()
        elapsed = (perf_counter() - started) * 1000
    check(response.status == 200 and json.loads(data)["outcome"] == outcome, "Unexpected warmed gate outcome")
    return elapsed


def gates(client, own, friend):
    snapshot_a = gate_request(client, "a", "valid-tickets")
    snapshot_b = gate_request(client, "b", "valid-tickets")
    check(snapshot_a["version"] == 1 and snapshot_a["publicKey"] == snapshot_b["publicKey"], "Feed keys disagree")
    check(all(any(t["ticketId"] == own["id"] for t in snapshot["tickets"])
              for snapshot in (snapshot_a, snapshot_b)), "Valid ticket was missing from a snapshot")
    client.get("/gate/valid-tickets", expected=401)
    match = own["matchId"]
    parts = own["qrToken"].split(".")
    parts[2] = ("B" if parts[2][0] == "A" else "A") + parts[2][1:]
    cases = [("ALTERED", scan_body(".".join(parts), match)), ("INVALID", scan_body("not-a-qr", match)),
             ("WRONG_MATCH", scan_body(own["qrToken"], "other-match"))]
    timings = []

    def scan(gate, body, expected):
        start = perf_counter()
        result = gate_request(client, gate, "scan-results", body)
        timings.append((perf_counter() - start) * 1000)
        check(result["outcome"] == expected, f"Gate expected {expected}: {result}")
        return result

    for expected, body in cases:
        scan("a", body, expected)
    check(gate_request(client, "a", "audit")["staffAlert"], "Repeated rejected scans should alert gate staff")
    first = scan_body(own["qrToken"], match, True)
    accepted = scan("a", first, "ACCEPTED")
    check(not accepted["duplicate"], "First gate result cannot be a duplicate upload")
    check(scan("a", first, "ACCEPTED")["duplicate"], "Identical offline upload was not idempotent")
    scan("a", scan_body(own["qrToken"], match, True, "REUSED"), "REUSED")
    started = perf_counter()
    scan("b", scan_body(own["qrToken"], match, True), "CROSS_GATE_REPLAY")
    reconnect_ms = (perf_counter() - started) * 1000
    scan("b", scan_body(own["qrToken"], match), "REUSED")
    check(any(r["outcome"] == "CROSS_GATE_REPLAY" for r in gate_request(client, "b", "audit")["records"]),
          "Cross-gate replay missing from the gate audit")
    conflict = gate_request(client, "a", "scan-results", dict(first, ticketToken="different"), 409)
    check(conflict["code"] == "SCAN_CONFLICT", "A changed replay reused an old scan ID")

    barrier = Barrier(2)

    def online(gate):
        barrier.wait(timeout=5)
        return gate_request(client, gate, "scan-results", scan_body(friend["qrToken"], match))["outcome"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = sorted(pool.map(online, ["a", "b"]))
    check(results == ["ACCEPTED", "REUSED"], f"Parallel online gate outcomes differ: {results}")
    warm = [
        timed_warm_scan(client, scan_body(".".join(parts), match), "ALTERED"),
        timed_warm_scan(client, scan_body("not-a-qr", match), "INVALID"),
        timed_warm_scan(client, scan_body(own["qrToken"], match), "REUSED"),
        timed_warm_scan(client, scan_body(own["qrToken"], match, True), "CROSS_GATE_REPLAY"),
    ]
    print(f"QAS-03 preliminary: invalid, altered, wrong-match, same-gate reuse and cross-gate reuse rejected; "
          f"{len(timings)} timed HTTPS scan requests, maximum {max(timings):.1f} ms; "
          f"cross-gate reconciliation response {reconnect_ms:.1f} ms; parallel scan accepted once; "
          f"{len(warm)} timed preconnected rejections, maximum {max(warm):.1f} ms")


def successful(client, admin, buyer, friend, fixture):
    match, _ = fixture("Paid")
    stand, _ = category(client, admin, match)
    reservation = hold(client, buyer["token"], stand, [buyer["user"]["id"], friend["user"]["id"]])["reservationId"]
    block = client.post("/checkout", {"reservationId": reservation}, buyer["token"], 409)
    check(block["code"] == "AUTHORIZATION_REQUIRED", "Checkout accepted without friend permission")
    request = client.post("/authorizations", {"reservationId": reservation, "friendId": friend["user"]["id"]},
                          buyer["token"], 201)["id"]
    client.post(f"/authorizations/{request}/decision", {"decision": "APPROVED"}, friend["token"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, retry = list(pool.map(lambda _: checkout(client, buyer["token"], reservation), range(2)))
    check(first == retry, "Concurrent checkout retry created a new attempt")
    payment = first
    check(scalar("payment", f"SELECT COUNT(*) FROM payment WHERE reservation_id='{reservation}'") == "1",
          "Payment row duplicated during checkout")
    client.get("/payments/" + payment, friend["token"], 403)
    check(find_ticket(client, buyer["token"], reservation) is None, "A ticket existed before payment")
    rejected = client.request("/payments/webhook", "POST", {
        "deliveryId": str(uuid4()), "paymentId": payment, "gatewayRef": "demo-" + payment,
        "amountEgp": 700, "outcome": "SUCCEEDED",
    }, expected=401, extra={"X-Gateway-Signature": "invalid"})[1]
    check(rejected["code"] == "INVALID_CALLBACK", "An invalid callback was accepted")
    simulate(client, buyer["token"], payment, "SUCCEEDED")
    state(client, buyer["token"], "reservations", reservation, "CONFIRMED")
    own = until(lambda: find_ticket(client, buyer["token"], reservation), "Buyer did not receive a ticket")
    other = until(lambda: find_ticket(client, friend["token"], reservation), "Friend did not receive a ticket")
    check(own["id"] != other["id"] and own["qrToken"] != other["qrToken"], "Tickets are not distinct")
    check(b64decode(client.get("/tickets/" + own["id"], buyer["token"])["qrPngBase64"]).startswith(b"\x89PNG"),
          "Ticket does not have a generated PNG")
    client.get("/tickets/" + other["id"], buyer["token"], 404)
    for fan, ticket in [(buyer, own), (friend, other)]:
        mail = mail_received(client, fan["user"]["email"], ticket["id"])
        check("fanzone-ticket.pdf" in json.dumps(mail), "Ticket email did not contain the PDF attachment")
    simulate(client, buyer["token"], payment, "REDELIVER")
    until(lambda: scalar("payment", f"SELECT deliveries FROM gateway_receipt WHERE payment_id='{payment}'") == "2",
          "A real signed callback replay was not recorded")
    confirmed = real_event("booking", "BookingConfirmed", "reservationId", reservation)
    replay("booking.confirmed", confirmed)
    replay_id = str(uuid4())
    replay("booking.confirmed", dict(confirmed, eventId=replay_id))
    until(lambda: scalar("ticketing", f"SELECT COUNT(*) FROM processed_event WHERE event_id='{replay_id}'") == "1",
          "Ticketing did not handle the duplicate reservation event")
    ticket_event = real_event("ticketing", "TicketIssued", "ticketId", own["id"])
    replay("ticketing.issued", ticket_event)
    sleep(1.2)
    check(scalar("ticketing", f"SELECT COUNT(*) FROM ticket_detail WHERE reservation_id='{reservation}'") == "2",
          "Reservation event replay issued more tickets")
    check(scalar("notification", f"SELECT COUNT(*) FROM email_log WHERE event_id='{ticket_event['eventId']}'") == "1",
          "Duplicate TicketIssued created a second email job")
    check(remaining(client, match, stand) == 2, "Confirmation altered already-reserved stock")
    print("PASS  Friend approval, verified callback, one ticket per holder, two PDF emails, JWT ownership and replay safeguards")
    gates(client, own, other)


def payment_attempt(client, admin, buyer, fixture, label):
    match, _ = fixture(label)
    stand, _ = category(client, admin, match, capacity=3)
    held = hold(client, buyer["token"], stand, [buyer["user"]["id"]])
    return match, stand, held, checkout(client, buyer["token"], held["reservationId"])


def outage_cases(client, admin, buyer, fixture):
    token = buyer["token"]
    match, stand, failed, payment = payment_attempt(client, admin, buyer, fixture, "Decline")
    simulate(client, token, payment, "FAILED")
    state(client, token, "reservations", failed["reservationId"], "PAYMENT_FAILED")
    check(remaining(client, match, stand) == 3 and find_ticket(client, token, failed["reservationId"]) is None,
          "Decline did not release inventory or issued a ticket")
    hold(client, token, stand, [buyer["user"]["id"]])

    _, _, delayed, payment = payment_attempt(client, admin, buyer, fixture, "Outage")
    _, _, watcher, watcher_payment = payment_attempt(client, admin, buyer, fixture, "Outage detector")
    simulate(client, token, payment, "PENDING")
    off = perf_counter()
    client.post("/payments/gateway", {"available": False}, admin)
    state(client, token, "payments", watcher_payment, "UNKNOWN")
    detection = perf_counter() - off
    extended = state(client, token, "reservations", watcher["reservationId"], "PAYMENT_UNKNOWN")
    real_deadline = datetime.fromisoformat(extended["expiresAt"].replace("Z", "+00:00"))
    initial = datetime.fromisoformat(watcher["expiresAt"].replace("Z", "+00:00"))
    check((real_deadline - initial).total_seconds() == 900, "Fallback did not use the bounded 15-minute extension")
    blocked = simulate(client, token, watcher_payment, "SUCCEEDED", 503)
    check(blocked["code"] == "GATEWAY_UNAVAILABLE", "The outage allowed a new charge")
    unaffected = 0
    for _ in range(6):
        client.get("/matches")
        unaffected += 1
    for label in ("Browse safety", "Reservation safety"):
        new_match, _ = fixture(label)
        new_stand, _ = category(client, admin, new_match)
        hold(client, token, new_stand, [buyer["user"]["id"]])
        unaffected += 1
    sleep(max(0, 8.5 - (perf_counter() - off)))
    check(client.get("/payments/" + payment, token)["status"] == "UNKNOWN", "Outage should keep payment unknown")
    recovery_start = perf_counter()
    client.post("/payments/gateway", {"available": True}, admin)
    resumed = state(client, token, "payments", watcher_payment, "PENDING")
    recovery = perf_counter() - recovery_start
    check(resumed["gatewayAvailable"], "Payment resumed before the gateway recovered")
    state(client, token, "reservations", delayed["reservationId"], "CONFIRMED")
    reconciled = perf_counter() - recovery_start
    check(scalar("payment", f"SELECT COUNT(*) FROM gateway_receipt WHERE payment_id='{payment}'") == "0",
          "The delayed case should reconcile without a callback")
    until(lambda: find_ticket(client, token, delayed["reservationId"]), "Recovered checkout did not issue a ticket")
    simulate(client, token, watcher_payment, "FAILED")
    state(client, token, "reservations", watcher["reservationId"], "PAYMENT_FAILED")
    print(f"QAS-02 preliminary: outage detection {detection:.3f} s; unpaid session ready after {recovery:.3f} s; "
          f"uncertain payment confirmed after {reconciled:.3f} s; {unaffected}/8 browse/hold requests succeeded; hold extended 900 s")

    late_match, late_stand, late, late_payment = payment_attempt(client, admin, buyer, fixture, "Late payment")
    simulate(client, token, late_payment, "PENDING")
    client.post("/payments/gateway", {"available": False}, admin)
    late_id = str(UUID(late["reservationId"]))
    state(client, token, "reservations", late_id, "PAYMENT_UNKNOWN")
    # Advance only this test checkout's deadline to exercise the actual cap and compensation jobs.
    mysql("booking", f"UPDATE checkout_attempt SET original_expires_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 16 MINUTE) "
          f"WHERE reservation_id='{late_id}'")
    mysql("booking", f"UPDATE reservation SET expires_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 SECOND) WHERE id='{late_id}'")
    state(client, token, "reservations", late_id, "EXPIRED")
    check(remaining(client, late_match, late_stand) == 3, "The cap did not release stock")
    sleep(8)
    client.post("/payments/gateway", {"available": True}, admin)
    state(client, token, "reservations", late_id, "REFUNDED")
    state(client, token, "payments", late_payment, "REFUNDED")
    check(find_ticket(client, token, late_id) is None and remaining(client, late_match, late_stand) == 3,
          "Late compensation issued a ticket or released inventory twice")
    print("PASS  Decline released stock, delayed payment reconciled, late capture after expiry was refunded with no ticket")


def main():
    client = Client()
    suffix = uuid4().hex[:8]
    admin = client.login("admin@fanzone.test")["token"]
    buyer = registered(client, "paid-" + suffix, "Checkout Buyer")
    friend = registered(client, "guest-" + suffix, "Checkout Friend")
    fixture, created = fixtures(client, admin, suffix)
    client.post("/payments/gateway", {"available": True}, admin)
    try:
        successful(client, admin, buyer, friend, fixture)
        outage_cases(client, admin, buyer, fixture)
        retry_policy()
    finally:
        client.post("/payments/gateway", {"available": True}, admin)
        hide_fixtures(client, admin, created)


if __name__ == "__main__":
    main()
