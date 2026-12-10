"""Verify Phase 2 against local HTTPS, MySQL, RabbitMQ and Mailpit."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from http.client import HTTPSConnection
import json
from math import ceil
import ssl
from threading import Barrier
from time import monotonic, perf_counter, sleep
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import UUID, uuid4

from phase1 import check, compose, get_json, isolated_ports, mysql

PASSWORD = "123456789"
ADMIN_PASSWORD = "987654321"


class Client:
    def __init__(self):
        site_port, mail_port = isolated_ports()
        self.site = "https://127.0.0.1:" + site_port
        self.mail = "http://127.0.0.1:" + mail_port
        certificate = compose("exec", "-T", "frontend", "cat", "/etc/fanzone/tls/localhost.crt").stdout
        self.tls = ssl.create_default_context(cadata=certificate)

    def request(self, path, method="GET", body=None, token=None, expected=200, extra=None):
        headers = {"Accept": "application/json", **(extra or {})}
        if token:
            headers["Authorization"] = "Bearer " + token
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = Request(self.site + "/api/v1" + path, method=method, headers=headers,
                          data=None if body is None else json.dumps(body).encode())
        try:
            response = urlopen(request, context=self.tls, timeout=15)
        except HTTPError as error:
            response = error
        with response:
            data = json.load(response)
            statuses = expected if isinstance(expected, tuple) else (expected,)
            check(response.status in statuses, f"{method} {path}: {response.status} {data}")
            return response.status, data

    def get(self, path, token=None, expected=200):
        return self.request(path, token=token, expected=expected)[1]

    def post(self, path, body=None, token=None, expected=200):
        return self.request(path, "POST", body, token, expected)[1]

    def put(self, path, body, token, expected=200):
        return self.request(path, "PUT", body, token, expected)[1]

    def login(self, email, password=None, expected=200):
        if password is None:
            password = ADMIN_PASSWORD if email.lower() == "admin@fanzone.test" else PASSWORD
        return self.post("/auth/login", {"email": email, "password": password}, expected=expected)


def iso(time):
    return time.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def until(action, message, seconds=15):
    until_time = monotonic() + seconds
    while monotonic() < until_time:
        value = action()
        if value:
            return value
        sleep(0.3)
    raise AssertionError(message)


def registration(alias, name):
    return {
        "fullName": name,
        "email": f"{alias}@fanzone.test",
        "phone": "01000003210",
        "identityType": "PASSPORT",
        "identityNumber": "QA" + sha256(alias.encode()).hexdigest()[:14].upper(),
        "password": PASSWORD,
        "confirmPassword": PASSWORD,
        "role": "ADMIN",
    }


def registered(client, alias, name):
    data = registration(alias, name)
    result = client.post("/auth/register", data, expected=201)
    check(result["role"] == "FAN" and set(result) == {"id", "name", "email", "role"},
          f"Invalid registration response for {alias}")
    return client.login(data["email"])


def fixtures(client, admin, tag):
    stadium = {"name": f"QA Arena {tag}", "location": "Cairo, Egypt", "capacity": 100}
    stadium_id = client.post("/admin/stadiums", stadium, admin, 201)["id"]
    stadium["location"] = "Giza, Egypt"
    check(client.put("/admin/stadiums/" + stadium_id, stadium, admin)["location"] == stadium["location"],
          "Stadium update did not persist")
    created = []

    def fixture(label, open_sales=True):
        now = datetime.now(timezone.utc)
        data = {"stadiumId": stadium_id, "homeTeam": f"QA {label} {tag}", "awayTeam": "QA Away",
                "publishedAt": iso(now - timedelta(minutes=60) if open_sales else now + timedelta(days=2)),
                "releaseAt": iso(now - timedelta(minutes=30) if open_sales else now + timedelta(days=3)),
                "kickoffAt": iso(now + timedelta(days=55))}
        match_id = client.post("/admin/matches", data, admin, 201)["id"]
        created.append((match_id, data))
        return match_id, data

    return fixture, created


def category(client, admin, match, stand="west", capacity=4, price=350):
    data = {"matchId": match, "standKey": stand, "name": stand.title() + " test stand",
            "capacity": capacity, "priceEgp": price}
    return client.post("/admin/categories", data, admin, 201)["id"], data


def remaining(client, match, category_id):
    return next(row["remaining"] for row in client.get("/matches/" + match)["categories"] if row["id"] == category_id)


def mail_received(client, recipient, text):
    def find():
        _, result, _ = get_json(client.mail + "/api/v1/messages")
        for message in result["messages"]:
            if not any(address["Address"] == recipient for address in message["To"]):
                continue
            _, detail, _ = get_json(client.mail + "/api/v1/message/" + message["ID"])
            if text in detail.get("Text", ""):
                return detail
        return None
    return until(find, f"Mailpit did not receive the expected message for {recipient}")


def expire(hold_id):
    # Advance only the test hold's deadline so the real expiry worker can be exercised without waiting ten minutes.
    hold_id = str(UUID(hold_id))
    mysql("booking", "UPDATE reservation SET expires_at=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 SECOND) "
          f"WHERE id='{hold_id}' AND status='HELD'")


def hold(client, buyer, category_id, holders):
    return client.post("/reservations", {"categoryId": category_id, "holderIds": holders}, buyer, 201)


def measure_race(client, admin, fixture, tag, concurrency, warm_tls):
    match_id, _ = fixture("Last Ticket")
    category_id, _ = category(client, admin, match_id, capacity=1)
    with ThreadPoolExecutor(max_workers=6) as pool:
        fans = list(pool.map(lambda index: registered(client, f"race-{tag}-{index}", f"Race Fan {index}"),
                             range(concurrency)))
    barrier = Barrier(concurrency)

    def attempt(fan):
        request = {"categoryId": category_id, "holderIds": [fan["user"]["id"]]}
        if not warm_tls:
            barrier.wait(timeout=15)
            start = perf_counter()
            status, body = client.request("/reservations", "POST", request, fan["token"], (201, 409, 500, 503))
            return (perf_counter() - start) * 1000, status, body, fan["token"]
        endpoint = urlsplit(client.site)
        body = json.dumps(request).encode()
        headers = {"Authorization": "Bearer " + fan["token"], "Content-Type": "application/json"}
        with closing(HTTPSConnection(endpoint.hostname, endpoint.port, timeout=15, context=client.tls)) as transport:
            transport.connect()
            barrier.wait(timeout=15)
            start = perf_counter()
            transport.request("POST", "/api/v1/reservations", body, headers)
            response = transport.getresponse()
            data = response.read()
            elapsed = (perf_counter() - start) * 1000
            return elapsed, response.status, json.loads(data), fan["token"]

    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        results = list(pool.map(attempt, fans))
    accepted = [result for result in results if result[1] == 201]
    sold_out = [result for result in results if result[1] == 409 and result[2].get("code") == "SOLD_OUT"]
    server_errors = sum(result[1] >= 500 for result in results)
    latencies = sorted(result[0] for result in results)
    p95 = latencies[ceil(len(latencies) * .95) - 1]
    p99 = latencies[ceil(len(latencies) * .99) - 1]
    check(len(accepted) == 1 and len(sold_out) == concurrency - 1 and not server_errors,
          f"Race result diverged: {[(r[1], r[2].get('code')) for r in results]}")
    winner = accepted[0]
    held = client.get("/reservations/" + winner[2]["reservationId"], winner[3])
    check(held["status"] == "HELD" and remaining(client, match_id, category_id) == 0, "Winning hold or stock was lost")
    counts = mysql("booking", f"SELECT COUNT(*) FROM reservation WHERE category_id='{category_id}' AND status='HELD'").stdout.strip()
    allocations = mysql("booking", f"SELECT COUNT(*) FROM holder_allocation WHERE match_id='{match_id}'").stdout.strip()
    check(counts == allocations == "1", f"Race database state was {counts} holds / {allocations} allocations")
    mode = "warm TLS" if warm_tls else "new HTTPS connections"
    print(f"PASS  Local QAS-01 sample ({mode}): {concurrency} concurrent, 1 accepted, {len(sold_out)} SOLD_OUT, "
          f"{server_errors} server errors, 0 accepted holds lost, p95 {p95:.1f} ms, p99 {p99:.1f} ms")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--concurrency", type=int, default=20)
    parser.add_argument("--warm-tls", action="store_true", help="Open TLS connections before timing reservation requests.")
    parser.add_argument("--race-only", action="store_true", help="Run just the local last-ticket experiment.")
    args = parser.parse_args()
    check(args.concurrency > 1, "Use at least two clients.")
    client = Client()
    tag = uuid4().hex[:8]
    admin = client.login("admin@fanzone.test")["token"]
    if args.race_only:
        fixture, created = fixtures(client, admin, tag)
        try:
            measure_race(client, admin, fixture, tag, args.concurrency, args.warm_tls)
        finally:
            hide_fixtures(client, admin, created)
        return
    buyer, friend, outsider = [registered(client, f"qa-{tag}-{role}", f"QA {role}")
                               for role in ("buyer", "friend", "outsider")]
    buyer_token, friend_token, outsider_token = [entry["token"] for entry in (buyer, friend, outsider)]
    buyer_id, friend_id = buyer["user"]["id"], friend["user"]["id"]
    client.post("/auth/register", registration(f"qa-{tag}-buyer", "Duplicate"), expected=409)
    client.login(buyer["user"]["email"], "wrong password", 401)
    client.get("/auth/me", expected=401)
    signature = buyer_token.rsplit(".", 1)[-1]
    altered = buyer_token[:-len(signature)] + ("A" if signature[0] != "A" else "B") + signature[1:]
    client.get("/auth/me", altered, 401)
    check(client.get("/auth/me", buyer_token)["id"] == buyer_id, "JWT identity differs")
    client.get("/admin/matches", buyer_token, 403)
    client.get("/reservations", admin, 403)
    for path in ("/support/operations", "/marketing/summary", "/admin/audit"):
        client.get(path, admin, 404)
    client.post("/admin/epfca/import", {}, admin, 404)
    for role in ("SUPPORT", "MARKETING"):
        retired = registered(client, f"retired-{tag}-{role}", "Retired role fixture")
        retired_id = retired["user"]["id"]
        mysql("account", f"UPDATE fan_user SET role='{role}' WHERE id='{retired_id}'")
        client.login(retired["user"]["email"], expected=401)
        client.get("/auth/me", retired["token"], 401)
        client.get("/reservations", retired["token"], 401)
        account_record = mysql("account", f"SELECT role FROM fan_user WHERE id='{retired_id}'").stdout.strip()
        check(account_record == role, "A retired account record changed during sign-in")
    print("PASS  Registration, JWT tamper rejection, role separation, retired accounts and removed endpoints")

    fixture, created = fixtures(client, admin, tag)
    try:
        match_id, match = fixture("Approval", open_sales=False)
        client.get("/matches/" + match_id, expected=404)
        west, west_data = category(client, admin, match_id)
        east, _ = category(client, admin, match_id, stand="east", capacity=2)
        closed = client.post("/reservations", {"categoryId": west, "holderIds": [buyer_id]}, buyer_token, 409)
        check(closed["code"] == "SALES_CLOSED", "Closed release accepted a reservation")
        invalid_schedule = dict(match, releaseAt=iso(datetime.now(timezone.utc) - timedelta(days=2)))
        client.put("/admin/matches/" + match_id, invalid_schedule, admin, 400)
        now = datetime.now(timezone.utc)
        match.update(publishedAt=iso(now - timedelta(hours=1)), releaseAt=iso(now - timedelta(minutes=30)))
        client.put("/admin/matches/" + match_id, match, admin)
        check(client.get("/matches/" + match_id)["stadium"]["location"] == "Giza, Egypt", "Public match missing updated venue")
        oversized = dict(west_data, capacity=101)
        check(client.put("/admin/categories/" + west, oversized, admin, 409)["code"] == "STADIUM_CAPACITY",
              "Stadium capacity limit was not enforced")

        lookup = client.post("/friends/lookup", {"email": friend["user"]["email"]}, buyer_token)
        check(lookup["id"] == friend_id, "Friend lookup returned the wrong holder")
        reservation = hold(client, buyer_token, west, [buyer_id, friend_id])
        hold_id = reservation["reservationId"]
        deadline = datetime.fromisoformat(reservation["expiresAt"].replace("Z", "+00:00")) - datetime.fromisoformat(
            reservation["serverTime"].replace("Z", "+00:00"))
        check(deadline.total_seconds() == 600 and remaining(client, match_id, west) == 2, "Hold deadline or stock is wrong")
        duplicate = client.post("/reservations", {"categoryId": east, "holderIds": [buyer_id]}, buyer_token, 409)
        check(duplicate["code"] == "HOLDER_ALREADY_ALLOCATED" and remaining(client, match_id, east) == 2,
              "Duplicate holder did not roll back the inventory decrement")
        client.put("/admin/categories/" + west, dict(west_data, capacity=1), admin, 409)
        client.put("/admin/categories/" + west, dict(west_data, capacity=5, priceEgp=375), admin)
        check(remaining(client, match_id, west) == 3, "Category edit did not preserve active allocation count")
        check(client.get("/reservations/" + hold_id, buyer_token)["totalAmountEgp"] == 700, "Hold lost its price snapshot")
        client.get("/reservations/" + hold_id, outsider_token, 403)
        request = {"reservationId": hold_id, "friendId": friend_id}
        authorization = client.post("/authorizations", request, buyer_token, 201)["id"]
        check(client.post("/authorizations", request, buyer_token)["id"] == authorization, "Request replay was not idempotent")
        blocked = client.post("/checkout", {"reservationId": hold_id}, buyer_token, 409)
        check(blocked["code"] == "AUTHORIZATION_REQUIRED", "Pending friend did not block checkout")
        client.post(f"/authorizations/{authorization}/decision", {"decision": "APPROVED"}, outsider_token, 403)
        requests = client.get("/authorizations", friend_token)["authorizations"]
        check(any(item["id"] == authorization and item["priceEgp"] == 350 for item in requests),
              "Friend did not receive the correct authorization context")
        mail_received(client, friend["user"]["email"], "?authorization=" + authorization)
        client.post(f"/authorizations/{authorization}/decision", {"decision": "APPROVED"}, friend_token)
        client.post(f"/authorizations/{authorization}/decision", {"decision": "APPROVED"}, friend_token)
        client.post(f"/authorizations/{authorization}/decision", {"decision": "REJECTED"}, friend_token, 409)
        checkout = client.post("/checkout", {"reservationId": hold_id, "validateOnly": True}, buyer_token)
        check(checkout["eligible"] and checkout["totalAmountEgp"] == 700, "Approved checkout was not validated")
        mail_received(client, buyer["user"]["email"], "Your friend approved")
        print("PASS  Admin create/edit, release rules, capacity preservation, stock rollback, approval, Mailpit and checkout")

        reject_match, _ = fixture("Rejection")
        reject_category, _ = category(client, admin, reject_match)
        rejected = hold(client, buyer_token, reject_category, [buyer_id, friend_id])["reservationId"]
        auth_id = client.post("/authorizations", {"reservationId": rejected, "friendId": friend_id}, buyer_token, 201)["id"]
        client.post(f"/authorizations/{auth_id}/decision", {"decision": "REJECTED"}, friend_token)
        blocked = client.post("/checkout", {"reservationId": rejected}, buyer_token, 409)
        check(blocked["code"] == "AUTHORIZATION_REJECTED", "Rejected friend did not block checkout")
        expire(hold_id)
        check(client.post("/checkout", {"reservationId": hold_id}, buyer_token, 410)["code"] == "HOLD_EXPIRED",
              "Expired hold did not return 410")
        until(lambda: remaining(client, match_id, west) == 5, "The expiry worker did not restore tickets")
        check(client.get("/reservations/" + hold_id, buyer_token)["status"] == "EXPIRED", "Expiry was not persisted")
        replacement = hold(client, buyer_token, west, [buyer_id])
        sleep(1.2)
        check(replacement["status"] == "HELD" and remaining(client, match_id, west) == 4,
              "Expiry released inventory twice or failed to release holder allocation")
        print("PASS  Rejection blocks checkout, 10-minute deadline, 410 expiry, inventory restored once, holder released")

        booking_audit = mysql("booking", "SELECT action,outcome FROM booking_audit "
                              f"WHERE resource_id='{match_id}'").stdout.splitlines()
        check("MATCH_CREATED\tOK" in booking_audit and "MATCH_UPDATED\tOK" in booking_audit,
              "Internal match audit records were not retained")
        client.post("/auth/logout", {}, outsider_token)
        client.get("/auth/me", outsider_token, 401)
        client.get("/reservations", outsider_token, 401)
        print("PASS  Internal admin write auditing and logout revocation across services")

        measure_race(client, admin, fixture, tag, args.concurrency, args.warm_tls)
    finally:
        hide_fixtures(client, admin, created)


def hide_fixtures(client, admin, created):
    now = datetime.now(timezone.utc)
    for fixture_id, data in created:
        client.put("/admin/matches/" + fixture_id,
                   dict(data, publishedAt=iso(now + timedelta(days=2)), releaseAt=iso(now + timedelta(days=3))), admin)


if __name__ == "__main__":
    main()
