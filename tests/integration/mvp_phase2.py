"""Verify the clean MVP seed and revised registration contract on isolated QA data."""

from uuid import uuid4

from phase1 import check, compose, mysql
from phase2 import Client, hold, registration
from phase3 import gate_request, gate_token


TEAMS = {
    "Pyramids FC", "Zamalek SC", "Al Ahly FC", "Cleopatra FC", "Ittihad Alexandria SC",
    "El Mokawloon SC", "Modern Sport Club", "Bank El Ahly", "El Masry SC", "Smouha SC",
    "Zed FC", "El Sharkia Enppi FC", "Ghazl El Mahalla", "Suez Petrojet FC", "Tala'ea El Gaish",
    "Wadi Degla FC", "Qanah FC", "Petrol Asyut", "Abo Qir Fertilizers", "El Gouna FC",
}


def main():
    client = Client()
    roles = mysql("account", "SELECT role, COUNT(*) FROM fan_user GROUP BY role").stdout.splitlines()
    check(set(roles) == {"ADMIN\t1", "FAN\t6", "GATE_WORKER\t1"}, "Clean QA database did not start with eight accounts")
    private_fields = mysql("account", "SELECT COUNT(DISTINCT u.phone), COUNT(DISTINCT u.identity_hash), "
                           "COUNT(i.encrypted_number) FROM fan_user u JOIN account_identity i ON i.user_id=u.id"
                           ).stdout.strip()
    check(private_fields == "8\t8\t8", "Synthetic phones or stored identity documents are missing or duplicated")
    emails = ["buyer", "friend", "fan3", "fan4", "fan5", "fan6"]
    fans = [client.login(alias.upper() + "@FANZONE.TEST") for alias in emails]
    check(all(fan["user"]["role"] == "FAN" for fan in fans), "A seeded Fan could not log in")
    admin = client.login("admin@fanzone.test")
    check(admin["user"]["role"] == "ADMIN", "Admin could not log in")
    client.get("/admin/matches", admin["token"])
    check(client.get("/payments/gateway", admin["token"])["available"], "The gateway control was unavailable")
    reply = compose("exec", "-T", "frontend", "curl", "--silent", "--output", "/dev/null", "--write-out", "%{http_code}",
                    "--header", "Content-Type: application/json", "--header",
                    "X-Service-Token: fanzone-local-phase2-service-token", "--data",
                    '{"userId":"' + admin["user"]["id"] + '"}', "http://account:8080/internal/recipient")
    check(reply.stdout.strip() == "404", "Admin was available as an email recipient")
    print("PASS  Six synthetic Fan logins, one Admin login, unique synthetic details and Admin email exclusion")

    matches = client.get("/matches")["matches"]
    check(len(matches) == 11 and {match[side] for match in matches for side in ("homeTeam", "awayTeam")} == TEAMS,
          "The synthetic schedule did not cover exactly the requested 20 clubs")
    by_id = {match["id"]: match for match in matches}
    check(by_id["ahly-zamalek"]["homeTeam"] == by_id["ahly-pyramids"]["homeTeam"] == "Al Ahly FC" and
          by_id["ahly-zamalek"]["awayTeam"] == "Zamalek SC" and by_id["ahly-pyramids"]["awayTeam"] == "Pyramids FC",
          "The featured fixture pairs were incorrect")
    check(sum(match["salesOpen"] and any(category["remaining"] for category in match["categories"]) for match in matches) >= 3,
          "Several immediately bookable fixtures were expected")
    check(any(not match["salesOpen"] for match in matches) and any(match["salesOpen"] and
          not any(category["remaining"] for category in match["categories"]) for match in matches), "A sale state is missing")
    print("PASS  Exact 20-club roster, 11 fixtures, both featured matchups and all three sale states")

    tag = uuid4().hex[:8]
    national = dict(registration("nid-" + tag, "QA National ID"), identityType="NATIONAL_ID",
                    identityNumber="0000" + str(int(tag, 16)).zfill(10))
    passport = registration("passport-" + tag, "QA Passport")
    national["email"] = "qa-" + tag + "@GMAIL.COM"
    passport["email"] = "qa-" + tag + "@iCloud.com"
    for payload in (national, passport):
        created = client.post("/auth/register", payload, expected=201)
        check(created["role"] == "FAN" and created["email"] == payload["email"].lower() and
              set(created) == {"id", "role", "email", "name"}, "The profile exposed a private field or failed normalization")
        client.login(payload["email"].lower())
    client.post("/auth/register", dict(passport, identityNumber=passport["identityNumber"].lower(),
                                      email=f"dup-id-{tag}@outlook.com"), expected=409)
    client.post("/auth/register", dict(national, email=national["email"].lower(), identityNumber="00000000000123"),
                expected=409)
    client.post("/auth/register", dict(passport, confirmPassword="123456780"), expected=400)
    client.post("/auth/register", dict(national, identityNumber="X123"), expected=400)
    client.post("/auth/register", dict(passport, phone=""), expected=400)
    print("PASS  National ID and passport registration, numeric passwords, normalized duplicates and invalid input")

    buyer, friend = fans[:2]
    target = client.post("/friends/lookup", {"email": "FRIEND@FANZONE.TEST"}, buyer["token"])
    check(target["id"] == friend["user"]["id"], "Mixed-case friend lookup failed")
    reservation = hold(client, buyer["token"], "ahly-pyramids-west", [buyer["user"]["id"], target["id"]])
    auth = client.post("/authorizations", {"reservationId": reservation["reservationId"], "friendId": target["id"]},
                       buyer["token"], 201)
    client.post("/authorizations/" + auth["id"] + "/decision", {"decision": "APPROVED"}, friend["token"])
    checkout = client.post("/checkout", {"reservationId": reservation["reservationId"], "validateOnly": True}, buyer["token"])
    check(checkout["eligible"], "The seeded Fan pair did not reach eligible checkout")
    for gate, wrong in (("a", "1111"), ("b", "0000")):
        gate_request(client, gate, "valid-tickets")
        client.request("/gate/valid-tickets", token=gate_token(client), expected=401,
                       extra={"X-Gate-ID": "gate-" + gate, "X-Gate-Key": wrong})
    print("PASS  Two seeded QA Fans completed friend approval; both new gate keys accepted and swapped keys rejected")


if __name__ == "__main__":
    main()
