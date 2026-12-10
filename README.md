# FanZone

FanZone is a local university prototype for Egyptian football ticketing. Browse the demo catalogue, walk through a Three.js players’ tunnel, preview the pitch from a stand, and reserve tickets. The same journey continues through friend approval, simulated payment, signed QR tickets, local email delivery and simulated gate validation.

## Start locally

With Docker Desktop running in Linux-container mode, open PowerShell in the FanZone folder and run:

```powershell
docker compose up --build --wait --wait-timeout 180
```

Open [FanZone](https://localhost:8443/) and the [Mailpit inbox](http://localhost:8025/). FanZone creates a self-signed certificate for localhost on first run. Review the browser’s local certificate prompt before opening the demo. The first build downloads the free base images and dependencies, then serves every frontend asset from localhost. Copy `.env.example` to `.env` to change the two host ports if needed.

Run `docker compose ps` to see service health and `docker compose logs --tail 50` to investigate startup. For an offline rehearsal after the images are cached, use `docker compose up --no-build --pull never --wait --wait-timeout 180` in the presentation shell. Keep the presentation volumes in place. `docker compose stop` pauses the stack while retaining its containers and data.

For the prepared university presentation, check the running project and keep its selected mail mode. The current presentation uses the approved Gmail overlay. Follow the [live demonstration runbook](docs/architecture/live-demo.md) for existing data and [Gmail setup](docs/architecture/gmail-setup.md) for activation. To start the prepared project specifically in Mailpit mode, use the private seed override.

```powershell
docker compose -p fanzone -f compose.yaml -f compose.presentation.yaml up -d --wait --wait-timeout 180
```

That override mounts `%LOCALAPPDATA%\FanZone\private\accounts.json` read-only. Account seeds only an empty account database. Use the base configuration for synthetic QA.

## Demo accounts

The presentation has six student Fans. Sign in with the assigned address and the shared local Fan demo password `123456789`. The addresses are distributed privately. The base Compose configuration seeds six synthetic Fans, including those shown below.

| Role | Email | Demo password |
|---|---|---|
| Buyer · synthetic Fan | `buyer@fanzone.test` | `123456789` |
| Friend · synthetic Fan | `friend@fanzone.test` | `123456789` |
| Admin | `admin@fanzone.test` | `987654321` |
| Gate Worker | `gate@fanzone.test` | `987654321` |

Use synthetic details when registering. Enter a 14-digit national ID or a 5–20-character passport number using letters and digits. Use a mobile number with 8–15 digits and an optional leading plus. Enter the same password twice. Mailpit captures local emails, including those addressed to the private Fan accounts.

1. Sign in as a Fan and open **Al Ahly FC vs Zamalek SC** from **Upcoming matches**. Use **Walk the tunnel** for the touchline reveal, then **Overhead view** or the stand list to compare views. Select a stand with at least two available tickets and choose **Reserve tickets**. Add the friend's registered email and hold both tickets.
2. Under **My bookings**, request approval. **Continue to payment** checks the hold and the friend's approval. Sign in as the friend in a separate browser profile or private window and approve from **Friend requests** or the Mailpit invitation.
3. Return to the buyer. Choose **Continue to payment**, then **Approve payment**. When Booking confirms, open **My tickets**. Each holder sees their own QR and receives an individual PDF in Mailpit. A buyer who reserved only for friends receives a confirmation without their tickets attached.
4. To demonstrate a decline, repeat the flow on another fixture and choose **Decline payment**. The booking status changes and the tickets return to that category. To demonstrate recovery, start **Delay payment result** and toggle **Simulate outage** in the Admin tab during the eight-second delay. After **Restore gateway**, the pending result reconciles automatically.
5. In a separate browser tab, use the main FanZone **Sign in** as Gate Worker. The Gate Worker dashboard opens automatically. Connect as Gate A with key `0000` or Gate B with `1111`. Select the ticket's match and paste **Gate simulator payload** from the ticket. The first scan succeeds and a repeated scan shows the ticket was already used.
6. To demonstrate offline replay, use a fresh unscanned ticket and connect both stations in separate authenticated tabs. Switch both offline, scan the same ticket and sync Gate A first. Gate B flags the cross-gate replay when it syncs. Sync before leaving the page. The offline feed remains in the tab for up to 15 minutes and only while the JWT is valid. [Role matrix and ADR](docs/architecture/ADR-011-authenticated-gate-worker.md)

The demo gateway handles synthetic outcomes. A confirmed allocation remains assigned to its holder for the match. Use a different on-sale fixture or newly registered synthetic accounts for repeat demonstrations.

In **Admin**, create or edit stadiums, matches and ticket categories using the three forms. Set the category's EGP price, capacity and stadium stand. Set publication, ticket release and kickoff in Cairo time. Use the separate **Simulated payment gateway** control for the outage demonstration.

The seeded schedule uses 20 Egyptian club names and 11 fictional fixtures. It includes **Al Ahly FC vs Pyramids FC** as a second featured game, **Ghazl El Mahalla vs Suez Petrojet FC** with a future release, and a sold-out **El Masry SC vs Smouha SC**. The fixture and ticket interfaces use the supplied local club crests, with the original CSS monograms as fallbacks.

## Architecture

| Container | Responsibility |
|---|---|
| Frontend | Nginx, local HTTPS, REST forwarding, static HTML/CSS/JavaScript and Three.js |
| Account | Registration, JWT issuance and verification, revocable Fan and Admin sessions, and internal security audit in `account_db` |
| Booking | Catalogue, administration, atomic holds, friend authorization, checkout coordination and inventory state in `booking_db` |
| Payment | Idempotent sessions, local provider adapter, verified callbacks, uncertain payment recovery and refunds in `payment_db` |
| Ticketing | Signed QR tickets, holder-only history, gate snapshots and scan audit in `ticketing_db` |
| Notification | Deduplicated authorization, purchase and PDF ticket emails in `notification_db`, consumed from RabbitMQ and delivered via Mailpit or opt-in Gmail SMTP |
| Infrastructure | MySQL, RabbitMQ and Mailpit on the Compose network |

Each Java service has its own image, schema credentials and readiness endpoint. `services/platform` holds JDBC, HTTP and RabbitMQ infrastructure code shared by the services. Review the [REST routes](contracts/rest/README.md), [event routes](contracts/events/README.md) and [implementation roadmap](PLAN.md).

## Email modes

Mailpit is the default for base Compose, offline rehearsals and all automated tests. Gmail delivery is opt-in through private AppData configuration and `compose.gmail.yaml`. Gmail authenticated over STARTTLS, and the operator reported receiving a real purchase confirmation in Spam. This is one successful delivery. Inbox placement remains a limitation. Use `.env.example` as an empty template and keep credentials in the private file outside the project. [Activation and no-send check](docs/architecture/gmail-setup.md) · [Operator evidence](docs/evidence/mvp-phase-4/gmail-recovery-2026-12-08.md)

## Verify with isolated data

Open a separate PowerShell window for QA. A new `fanzone-test-*` project gives MySQL, RabbitMQ and TLS their own named volumes and network. Use free loopback ports and keep the presentation at `8443` and `8025`. The Python and Chrome harnesses require the named test project and verify its mappings before making changes. Tests create synthetic records and may restart services within that project.

```powershell
$env:FANZONE_TEST_PROJECT = 'fanzone-test-rehearsal'
$env:FANZONE_HTTPS_PORT = '18443'
$env:FANZONE_MAIL_PORT = '18025'
$env:FANZONE_URL = 'https://localhost:18443/'
$env:FANZONE_MAIL_URL = 'http://localhost:18025/'
$env:PYTHONUTF8 = '1'

docker compose -p $env:FANZONE_TEST_PROJECT --progress plain build --no-cache account
docker compose -p $env:FANZONE_TEST_PROJECT up --build --wait --wait-timeout 180
```

The first build command runs the Java 21 Maven reactor and all JUnit tests. Run the Phase 1 suite first so it can verify the original seed inventory. Check each command’s exit code before continuing.

```powershell
python -B -u .\tests\integration\phase1.py
python -B -u .\tests\integration\mvp_phase2.py
python -B -u .\tests\integration\gate_worker.py
python -B -u .\tests\integration\phase2.py
python -B -u .\tests\integration\phase3.py

foreach ($probe in 'rush','outage','gates','restart','boundaries') {
    python -B -u .\tests\integration\phase5.py $probe --evidence .\docs\evidence\rehearsal
    if ($LASTEXITCODE) { break }
}
```

For PDF verification, install the synthetic QA renderer dependencies OpenCV, NumPy, Pillow and pypdfium2, then run `python -B -u tests/integration/phase4.py --evidence docs/evidence/rehearsal/mailpit` against the same isolated stack. The application generates PDFs in Java. [PDF and SMTP methods](docs/evidence/mvp-phase-4/README.md)

The browser suites use Node.js 22+ and Chrome. Use `$node = 'node'` if Node is on PATH. On the development machine, RStudio provides the runtime shown below. The base seed includes upcoming fixtures for the browser tests. Run browser tests apart from the load probes to keep their timings interpretable.

```powershell
$node = 'C:\Program Files\RStudio\resources\app\bin\node\node.exe'
foreach ($suite in 'stadium','phase2','phase3','phase4') {
    & $node ".\tests\e2e\$suite.mjs"
    if ($LASTEXITCODE) { break }
}
```

`CHROME_PATH` overrides the executable location. `FANZONE_SCREENSHOTS` selects a directory for Chrome captures. Use a new test project name and free ports for a fresh-data rerun. When finished, `docker compose -p $env:FANZONE_TEST_PROJECT stop` pauses the QA stack and retains its data. Use the presentation shell for the university demo.

Read the [December Phase 5 technical report](docs/architecture/mvp-phase-5-review.md), [raw evidence](docs/evidence/mvp-phase-5/README.md), [Milestone 3](docs/milestones/Milestone-3.md), [Milestone 4](docs/milestones/Milestone-4.md) and [live demo guide](docs/architecture/live-demo.md). The [November Phase 5 review](docs/architecture/phase-5-review.md) is historical.

## Assets

The stadium, pitch, tunnel surfaces and stadium lettering are generated in the project. `frontend/public/assets/matchnight.webp` is an original image generated for the prototype and packaged with the frontend. The club crests come from the supplied `Club_Logos` folder. Runtime copies live under `frontend/public/assets/club-logos`. The source files did not include attribution or license documentation. [Club mapping and asset notes](docs/evidence/club-logos/README.md)

The reference video and extracted frames are retained for the design review. Three.js and its OrbitControls addon are MIT-licensed and bundled locally, with their license served at `/vendor/three/LICENSE`. [Three.js installation guide](https://threejs.org/manual/pages/installation.html)

The Phase 3 [visual review](docs/evidence/mvp-phase-3/README.md) includes the tunnel, pitch reveal, overhead and spectator captures, the Intel UHD measurements and browser runs. Crowd silhouettes, supporter flags, banners and textures are drawn locally by the browser.

Ticket QR images are generated locally with ZXing Core. [ZXing QR encoder documentation](https://zxing.github.io/zxing/apidocs/com/google/zxing/qrcode/QRCodeWriter.html)
