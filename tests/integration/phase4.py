"""Verify actual Mailpit MIME, rendered PDF tickets and SMTP recovery with synthetic accounts."""

from argparse import ArgumentParser
from email import policy
from email.parser import BytesParser
from http.client import HTTPException
import json
from pathlib import Path
from time import sleep
from urllib.request import urlopen
from uuid import uuid4

import cv2
import numpy as np
import pypdfium2 as pdfium

from phase1 import check, compose
from phase2 import Client, category, fixtures, hide_fixtures, hold, mail_received, registered, until
from phase3 import checkout, find_ticket, gate_request, real_event, replay, scalar, scan_body, simulate, state


def captured(client, address, reference):
    details = mail_received(client, address, reference)
    message_id = details["ID"]
    with urlopen(client.mail + "/api/v1/message/" + message_id + "/raw", timeout=10) as raw:
        mime = BytesParser(policy=policy.default).parsebytes(raw.read())
    check([item.addr_spec for item in mime["To"].addresses] == [address], "SMTP sent to an unexpected recipient set")
    check(mime["Cc"] is None and mime["Bcc"] is None, "The delivery unexpectedly copied recipients")
    return mime


def inspect_pdf(client, fan, ticket, amount, artifact=None):
    mime = captured(client, fan["user"]["email"], ticket["id"])
    plain = mime.get_body(("plain",)).get_content()
    html = mime.get_body(("html",)).get_content()
    expected = (fan["user"]["name"], ticket["match"], ticket["venue"], ticket["category"],
                ticket["reservationId"], ticket["id"], amount, "Cairo time")
    check(all(value in plain and value in html for value in expected), "Confirmation lost booking or price information")
    check("localhost" not in plain + html and "PDF ticket is attached" in plain, "Ticket unavailable without the local site")
    parts = list(mime.iter_attachments())
    check(len(parts) == 1 and parts[0].get_filename() == "fanzone-ticket.pdf" and
          parts[0].get_content_type() == "application/pdf", "Expected exactly one individual PDF")
    data = parts[0].get_payload(decode=True)
    with pdfium.PdfDocument(data) as pdf:
        check(len(pdf) == 1, "The PDF ticket should fit one page")
        page = pdf[0]
        extracted = page.get_textpage().get_text_bounded()
        check(all(value in extracted for value in expected), "A ticket field was missing from the rendered PDF text")
        check("NATIONAL_ID" not in extracted and "PASSPORT" not in extracted, "An identity document field appeared")
        image = page.render(scale=2.5).to_pil()
        qr = np.asarray(image.crop((535, 930, 986, 1383)).convert("L"))
        decoded, _, _ = cv2.QRCodeDetector().detectAndDecode(qr)
        check(decoded == ticket["qrToken"], "The rendered PDF did not decode to the issued signed QR token")
        if artifact:
            (artifact / "sample-ticket.pdf").write_bytes(data)
            image.save(artifact / "sample-ticket.png")
            (artifact / "sample-confirmation.html").write_text(html, encoding="utf-8")
    result = gate_request(client, "a", "scan-results", scan_body(decoded, ticket["matchId"]))
    check(result["outcome"] == "ACCEPTED", "Gate did not accept the decoded PDF QR")
    result = gate_request(client, "b", "scan-results", scan_body(decoded, ticket["matchId"]))
    check(result["outcome"] == "REUSED", "Gate accepted the PDF QR twice")
    return decoded, str(mime["Message-ID"])


def publish_checkout(client, buyer, reservation):
    payment = checkout(client, buyer["token"], reservation)
    simulate(client, buyer["token"], payment, "SUCCEEDED")
    state(client, buyer["token"], "reservations", reservation, "CONFIRMED")
    return payment


def mailpit_available(client):
    try:
        with urlopen(client.mail + "/api/v1/messages?limit=1", timeout=3) as response:
            return response.status == 200
    except (OSError, HTTPException):
        return False


def main():
    parser = ArgumentParser()
    parser.add_argument("--evidence", type=Path, required=True)
    output = parser.parse_args().evidence
    output.mkdir(exist_ok=True, parents=True)
    client = Client()
    check("Notification SMTP mode: mailpit" in compose("logs", "--no-color", "notification").stdout,
          "The isolated verification needs Mailpit mode")
    admin = client.login("admin@fanzone.test")["token"]
    tag = "m4-" + uuid4().hex[:8]
    buyer, friend, second = [registered(client, f"{tag}-{index}", label) for index, label in
                             enumerate(("PDF Demo Buyer", "PDF Demo Friend", "PDF Second Friend"))]
    fixture, created = fixtures(client, admin, tag)
    try:
        match, _ = fixture("Retry")
        stand, _ = category(client, admin, match)
        reservation = hold(client, buyer["token"], stand, [buyer["user"]["id"]])["reservationId"]
        compose("stop", "mailpit")
        try:
            payment = publish_checkout(client, buyer, reservation)
            ticket = until(lambda: find_ticket(client, buyer["token"], reservation), "Ticket was lost during SMTP outage")
            event = real_event("ticketing", "TicketIssued", "ticketId", ticket["id"])
            job_sql = ("SELECT CONCAT(l.status, ':', d.attempts) FROM email_log l "
                       "JOIN ticket_email_delivery d ON d.email_log_id=l.id WHERE l.event_id='" + event["eventId"] + "'")
            attempt = until(lambda: scalar("notification", job_sql) in ("PENDING:1", "PENDING:2"),
                            "An SMTP failure did not leave a persisted retry")
            check(attempt and ticket["status"] == "VALID", "SMTP recovery altered ticket validity")
            state(client, buyer["token"], "payments", payment, "SUCCEEDED")
            check(any(item["ticketId"] == ticket["id"] for item in gate_request(client, "a", "valid-tickets")["tickets"]),
                  "Gate feed omitted the ticket while SMTP was down")
        finally:
            compose("start", "mailpit")
            until(lambda: mailpit_available(client), "Mailpit did not become ready after restart", seconds=25)
        _, message_id = inspect_pdf(client, buyer, ticket, "350.00 EGP", output)
        check(scalar("notification", job_sql).startswith("SENT:"), "Recovered delivery did not reach SENT")
        replay("ticketing.issued", event)
        sleep(1.8)
        check(scalar("notification", f"SELECT COUNT(*) FROM email_log WHERE event_id='{event['eventId']}'") == "1",
              "RabbitMQ replay created a second job")
        with urlopen(client.mail + "/api/v1/messages", timeout=10) as inbox:
            messages = json.load(inbox)["messages"]
        check(sum(row["MessageID"].strip("<>") == message_id.strip("<>") for row in messages) == 1,
              "RabbitMQ replay caused a second SMTP delivery")
        print("PASS  SMTP outage retained the confirmed booking and valid ticket; retry sent one renderable PDF and replay was deduplicated")

        group, _ = fixture("Group")
        group_stand, _ = category(client, admin, group)
        group_reservation = hold(client, buyer["token"], group_stand,
                                 [friend["user"]["id"], second["user"]["id"]])["reservationId"]
        for holder in (friend, second):
            auth = client.post("/authorizations", {"reservationId": group_reservation, "friendId": holder["user"]["id"]},
                               buyer["token"], 201)["id"]
            invitation = captured(client, holder["user"]["email"], auth).get_body(("plain",)).get_content()
            check("local FanZone application" in invitation and "Friend requests" in invitation,
                  "Invitation did not explain the local access requirement")
            client.post(f"/authorizations/{auth}/decision", {"decision": "APPROVED"}, holder["token"])
            captured(client, buyer["user"]["email"], "Your friend approved")
        publish_checkout(client, buyer, group_reservation)
        pdf_tokens = []
        for holder in (friend, second):
            item = until(lambda: find_ticket(client, holder["token"], group_reservation), "Group holder's ticket missing")
            pdf_tokens.append(inspect_pdf(client, holder, item, "350.00 EGP")[0])
        buyer_receipt = captured(client, buyer["user"]["email"], group_reservation)
        check("700.00 EGP" in buyer_receipt.get_body(("html",)).get_content() and
              not list(buyer_receipt.iter_attachments()) and len(set(pdf_tokens)) == 2,
              "Group receipt or per-holder delivery was incorrect")
        check(find_ticket(client, buyer["token"], group_reservation) is None, "A buyer-only receipt exposed a ticket")
        print("PASS  Group purchase sent two distinct signed PDFs to their holders and a separate HTML buyer receipt")

        reject, _ = fixture("Reject")
        reject_stand, _ = category(client, admin, reject)
        rejected = hold(client, buyer["token"], reject_stand, [second["user"]["id"]])["reservationId"]
        auth_id = client.post("/authorizations", {"reservationId": rejected, "friendId": second["user"]["id"]},
                              buyer["token"], 201)["id"]
        client.post(f"/authorizations/{auth_id}/decision", {"decision": "REJECTED"}, second["token"])
        captured(client, buyer["user"]["email"], "Your friend rejected")
        client.post("/checkout", {"reservationId": rejected}, buyer["token"], 409)
        print("PASS  Rejection notification arrived and the rejected checkout stayed blocked")
    finally:
        hide_fixtures(client, admin, created)


if __name__ == "__main__":
    main()
