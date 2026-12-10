"""Exercise Gate Worker sessions and permissions with the isolated QA database."""
from uuid import uuid4

from phase1 import check, compose, mysql
from phase2 import Client, registration
from phase3 import scan_body
from phase5 import ready


def main():
    client = Client()
    email = "gate@fanzone.test"
    password = "987654321"
    client.login(email, "incorrect-demo-password", 401)
    worker = client.login(email, password)
    fan = client.login("buyer@fanzone.test")
    admin = client.login("admin@fanzone.test")
    token = worker["token"]
    check([worker["user"]["role"], fan["user"]["role"], admin["user"]["role"]]
          == ["GATE_WORKER", "FAN", "ADMIN"], "Unexpected account roles")
    check(worker["user"]["name"] == "FanZone Gate Worker" and worker["user"]["id"] != admin["user"]["id"],
          "Gate Worker does not have a distinct identity")
    check(client.get("/auth/me", token)["expiresAt"] == worker["expiresAt"], "Session expiry disagrees")
    print("PASS  Gate Worker, Admin and Fan login; incorrect Gate Worker password rejected")

    headers = {"X-Gate-ID": "gate-a", "X-Gate-Key": "0000"}
    for path, method, body in (
        ("valid-tickets", "GET", None), ("audit", "GET", None),
        ("scan-results", "POST", scan_body("invalid-token", "ahly-zamalek")),
    ):
        for caller, code in ((None, 401), (fan["token"], 403), (admin["token"], 403)):
            client.request("/gate/" + path, method, body, caller, code, headers)
    for gate, key in (("a", "0000"), ("b", "1111")):
        station = {"X-Gate-ID": "gate-" + gate, "X-Gate-Key": key}
        snapshot = client.request("/gate/valid-tickets", token=token, extra=station)[1]
        check(set(snapshot) == {"version", "createdAt", "publicKey", "tickets", "matches"}, "Gate feed fields changed")
        client.request("/gate/audit", token=token, extra=station)
        client.request("/gate/audit", token=token, extra={**station, "X-Gate-Key": "1111" if gate == "a" else "0000"},
                       expected=401)
    for path in ("/admin/matches", "/payments/gateway", "/tickets/me", "/reservations"):
        client.get(path, token, 403)
    print("PASS  JWT and station keys enforced on every gate route; worker denied Admin, payment and Fan operations")

    signup = registration("gate-role-" + uuid4().hex[:8], "Role test")
    client.post("/auth/register", {**signup, "email": email, "role": "GATE_WORKER"}, expected=409)
    profile = client.post("/auth/register", {**signup, "role": "GATE_WORKER"}, expected=201)
    check(profile["role"] == client.login(signup["email"])["user"]["role"] == "FAN", "Public registration granted a role")
    client.request("/auth/me", "PATCH", {"role": "ADMIN"}, token, 405)
    client.post("/auth/logout", token=token)
    client.request("/gate/valid-tickets", token=token, expected=401, extra=headers)
    token = client.login(email, password)["token"]
    user = worker["user"]["id"]
    mysql("account", f"UPDATE auth_session SET expires_at=UTC_TIMESTAMP(6) WHERE user_id='{user}'")
    client.get("/auth/me", token, 401)
    client.request("/gate/audit", token=token, expected=401, extra=headers)
    print("PASS  Worker registration and escalation denied; logout and expired sessions reject gate data access")

    # Restart only the isolated Account container to exercise startup against populated data.
    fingerprint = f"SELECT SHA2(CONCAT_WS('|',id,password_hash,role),256) FROM fan_user WHERE id='{user}'"
    before = mysql("account", fingerprint).stdout.strip()
    compose("restart", "account")
    ready(client, "account")
    check(before and before == mysql("account", fingerprint).stdout.strip()
          and mysql("account", f"SELECT COUNT(*) FROM fan_user WHERE email='{email}'").stdout.strip() == "1",
          "Repeated startup duplicated or replaced the Gate Worker")
    print("PASS  Gate Worker provisioning is idempotent across Account restart")


if __name__ == "__main__":
    main()
