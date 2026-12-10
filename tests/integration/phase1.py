"""Run the Phase 1 infrastructure checks against the local Compose stack."""

import base64
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[2]
DATABASE_TABLES = {
    "account": "fan_user",
    "booking": "ticket_category",
    "payment": "payment",
    "ticketing": "ticket",
    "notification": "email_log",
}


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def compose(*arguments, stdin=None, expect_success=True):
    project = os.environ.get("FANZONE_TEST_PROJECT", "")
    check(re.fullmatch(r"fanzone-test-[a-z0-9-]+", project),
          "Set FANZONE_TEST_PROJECT to a dedicated fanzone-test-* Compose project.")
    result = subprocess.run(
        ["docker", "compose", "-f", str(ROOT / "compose.yaml"), "-p", project, *arguments],
        input=stdin, cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=40,
    )
    if expect_success and result.returncode:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return result


@lru_cache(maxsize=1)
def isolated_ports():
    project = os.environ.get("FANZONE_TEST_PROJECT", "")
    config = json.loads(compose("config", "--format", "json").stdout)
    for volume in ("mysql-data", "rabbit-data", "frontend-tls"):
        definition = config["volumes"][volume]
        check(definition["name"] == f"{project}_{volume}" and not definition.get("external"),
              f"Unsafe volume mapping for {volume}")
    ports = []
    for service, target in (("frontend", "443"), ("mailpit", "8025")):
        port = str(config["services"][service]["ports"][0]["published"])
        actual = compose("port", service, target).stdout.strip()
        check(port not in {"8443", "8025"} and actual == f"127.0.0.1:{port}",
              f"Unsafe or inactive port mapping for {project}/{service}: {actual}")
        ports.append(port)
    return tuple(ports)


def get_json(url, context=None, method="GET", headers=None):
    request = Request(url, method=method, headers=headers or {})
    try:
        response = urlopen(request, context=context, timeout=8)
    except HTTPError as error:
        response = error
    with response:
        return response.status, json.load(response), response.headers


def check_rest(site, tls):
    for service in DATABASE_TABLES:
        status, data, _ = get_json(f"{site}/api/v1/health/{service}", tls)
        dependencies = {"mysql": True}
        if service != "account":
            dependencies["rabbitmq"] = True
        if service == "notification":
            dependencies["smtp"] = True
        check(status == 200 and data["service"] == service and data["status"] == "UP"
              and data["dependencies"] == dependencies, f"{service} readiness differs: {data}")
    print("PASS  5 Java readiness endpoints with live dependency checks")

    status, data, _ = get_json(f"{site}/api/v1/matches", tls)
    check(status == 200, f"Match catalogue returned {status}")
    match = next(item for item in data["matches"] if item["id"] == "ahly-zamalek")
    check(match["stadium"]["id"] == "cairo-international", "Fixture venue is missing")
    categories = {item["standKey"]: (item["priceEgp"], item["remaining"]) for item in match["categories"]}
    check(categories == {"west": (950, 15000), "east": (650, 16500), "north": (350, 13500), "south": (350, 0)},
          f"Unexpected seeded categories: {categories}")
    status, detail, _ = get_json(f"{site}/api/v1/matches/{match['id']}", tls)
    check(status == 200 and detail == match, "Catalogue and detail disagree")

    correlation = "phase1-rest-smoke"
    status, error, headers = get_json(f"{site}/api/v1/matches/missing-fixture", tls,
                                      headers={"X-Correlation-ID": correlation})
    check(status == 404 and error["code"] == "NOT_FOUND" and error["correlationId"] == correlation
          and headers["X-Correlation-ID"] == correlation, "Missing match did not return the contract error")
    status, error, headers = get_json(f"{site}/api/v1/matches", tls, method="POST")
    check(status == 405 and error["code"] == "METHOD_NOT_ALLOWED" and headers["Allow"] == "GET",
          "Read-only catalogue did not reject POST")
    print("PASS  MySQL-backed catalogue and detail, sold-out category, 404 and 405 contracts")


def mysql(service, sql, expect_success=True):
    isolated_ports()
    return compose(
        "exec", "-T", "mysql", "env", f"MYSQL_PWD=fanzone-demo-{service}", "mysql", "--host=127.0.0.1",
        f"--user={service}_app", f"--database={service}_db", "--batch", "--skip-column-names", f"--execute={sql}",
        expect_success=expect_success,
    )


def check_database_grants():
    services = list(DATABASE_TABLES)
    for index, service in enumerate(services):
        table = DATABASE_TABLES[service]
        own = mysql(service, f"SELECT DATABASE(), COUNT(*) FROM {table}")
        check(own.stdout.startswith(f"{service}_db\t"), f"{service} could not query its migrated schema")
        foreign = services[(index + 1) % len(services)]
        denied = mysql(service, f"SELECT COUNT(*) FROM {foreign}_db.{DATABASE_TABLES[foreign]}", False)
        check(denied.returncode != 0 and "denied" in denied.stderr.lower(), f"{service} cross-schema read was permitted")
    print("PASS  5 migrated schemas and 5 cross-schema denials using actual service credentials")


def broker(method, path, body=None):
    isolated_ports()
    auth = base64.b64encode(b"fanzone:fanzone-demo-broker").decode("ascii")
    arguments = ["exec", "-T", "frontend", "curl", "--silent", "--show-error", "--fail", "--max-time", "8",
                 "--request", method, "--header", f"Authorization: Basic {auth}"]
    if body is not None:
        arguments += ["--header", "Content-Type: application/json", "--data-binary", "@-"]
    result = compose(*arguments, f"http://rabbitmq:15672/api/{path}",
                     stdin=json.dumps(body) if body is not None else None)
    return json.loads(result.stdout) if result.stdout.strip() else None


def check_broker():
    queues = broker("GET", "queues/%2F")
    durable = {queue["name"] for queue in queues if queue["durable"]}
    expected_queues = {f"fanzone.{service}{suffix}" for service in DATABASE_TABLES if service != "account"
                       for suffix in ("", ".dead")}
    check(expected_queues <= durable, f"Missing durable queues: {expected_queues - durable}")
    bindings = broker("GET", "bindings/%2F")
    expected_bindings = {
        ("fanzone.events", "payment.succeeded", "fanzone.booking"),
        ("fanzone.events", "booking.compensation-requested", "fanzone.payment"),
        ("fanzone.events", "booking.confirmed", "fanzone.ticketing"),
        ("fanzone.events", "ticketing.issued", "fanzone.notification"),
    }
    actual_bindings = {(item["source"], item["routing_key"], item["destination"]) for item in bindings}
    check(expected_bindings <= actual_bindings, "Business queues are missing their expected bindings")

    token = uuid4().hex
    queue = quote(f"fanzone.smoke.{token}", safe="")
    queue_path = f"queues/%2F/{queue}"
    routing_key = f"smoke.phase1.{token}"
    broker("PUT", queue_path, {"durable": False, "auto_delete": False, "arguments": {}})
    try:
        broker("POST", f"bindings/%2F/e/fanzone.events/q/{queue}", {"routing_key": routing_key, "arguments": {}})
        result = broker("POST", "exchanges/%2F/fanzone.events/publish", {
            "properties": {}, "routing_key": routing_key, "payload": token, "payload_encoding": "string"
        })
        check(result["routed"], "RabbitMQ did not route the test payload")
        received = broker("POST", f"{queue_path}/get", {
            "count": 1, "ackmode": "ack_requeue_false", "encoding": "auto", "truncate": 1000
        })
        check(len(received) == 1 and received[0]["payload"] == token, "RabbitMQ returned the wrong payload")
    finally:
        broker("DELETE", queue_path)
    print("PASS  8 durable business/dead-letter queues, expected bindings and a real RabbitMQ round trip")


def check_smtp(mail_port):
    subject = "FanZone Phase 1 infrastructure probe " + uuid4().hex[:8]
    message = (
        "From: smoke@fanzone.test\r\nTo: demo@fanzone.test\r\n"
        f"Subject: {subject}\r\n\r\nSynthetic SMTP transport check.\r\n"
    )
    compose("exec", "-T", "frontend", "curl", "--silent", "--show-error", "--max-time", "8",
            "--url", "smtp://mailpit:1025", "--mail-from", "smoke@fanzone.test",
            "--mail-rcpt", "demo@fanzone.test", "--upload-file", "-", stdin=message)
    for _ in range(8):
        status, result, _ = get_json(f"http://127.0.0.1:{mail_port}/api/v1/messages")
        if status == 200 and any(item["Subject"] == subject for item in result["messages"]):
            print("PASS  Synthetic SMTP message accepted and visible in Mailpit")
            return
        time.sleep(0.25)
    raise AssertionError("Mailpit did not capture the test message")


def main():
    site_port, mail_port = isolated_ports()
    certificate = compose("exec", "-T", "frontend", "cat", "/etc/fanzone/tls/localhost.crt").stdout
    tls = ssl.create_default_context(cadata=certificate)
    check_rest(f"https://127.0.0.1:{site_port}", tls)
    check_database_grants()
    check_broker()
    check_smtp(mail_port)


if __name__ == "__main__":
    main()
