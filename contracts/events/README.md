# FanZone event contracts

RabbitMQ declares the durable `fanzone.events` topic exchange and one durable queue per participating service. Delivery failures can route to the corresponding `fanzone.<service>.dead` queue through the `fanzone.dead-letters` exchange.

| Routing key | Event type | Consumer queue |
|---|---|---|
| `payment.succeeded` | PaymentSucceeded | `fanzone.booking` |
| `payment.failed` | PaymentFailed | `fanzone.booking` |
| `payment.uncertain` | PaymentUncertain | `fanzone.booking` |
| `payment.compensated` | PaymentCompensated | `fanzone.booking` |
| `booking.compensation-requested` | PaymentCompensationRequested | `fanzone.payment` |
| `booking.confirmed` | BookingConfirmed | `fanzone.ticketing`, `fanzone.notification` |
| `booking.authorization-requested` | AuthorizationRequested | `fanzone.notification` |
| `booking.authorization-decided` | AuthorizationDecided | `fanzone.notification` |
| `ticketing.issued` | TicketIssued | `fanzone.notification` |

The wire envelope is defined in [envelope-v1.schema.json](envelope-v1.schema.json). Phase 2 implements `AuthorizationRequested` and `AuthorizationDecided`. Both carry `authorizationId`, `reservationId` and `recipientId`. The latter also carries `decision`. Account resolves the transactional address at delivery time.

Booking writes an event to its outbox in the same transaction as the authorization change. It marks the event sent after a RabbitMQ publisher confirmation. Notification commits a deduplicated email job before acknowledging delivery. Handler failures retry up to three times before dead-lettering. Local SMTP delivery has its own retry state.

Phase 4 adds `buyerId` to new `BookingConfirmed` payloads. Notification sends a separate purchase receipt only when that buyer is absent from the holder items. A buyer who holds a ticket receives the confirmation and PDF together. Historical version-1 messages without `buyerId` remain valid. A `TicketIssued` event continues to identify one holder and produces one PDF attachment with that holder's existing signed QR. SMTP retries use delivery records independently of broker redelivery.

Payment outcome messages use `paymentId`, `reservationId`, `amountEgp` and `gatewayRef`. Booking requests compensation with the first three fields after a verified late charge. `PaymentCompensated` confirms the simulated refund.

`BookingConfirmed` includes the confirmed reservation, payment and match IDs, a match display snapshot and reservation item IDs with their holder IDs. Ticketing issues one ticket per unique reservation item. `TicketIssued` carries `ticketId`, `reservationId` and `recipientId`. Notification fetches the QR from Ticketing through its private endpoint and resolves the recipient through Account.

Booking, Payment and Ticketing publish outbox records after local commit and acknowledge incoming messages after their processed-event transaction commits. Notification uses its unique delivery log to claim the inbox event and schedules SMTP separately.
