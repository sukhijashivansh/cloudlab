# PocketCloud

Your own cloud, on your laptop. An AWS-compatible console for practicing VPC and EC2: real instances, real load balancers, nothing billed.

## Requirements

- Docker Desktop
- Node.js 20+
- Nothing else: `docker compose up -d` builds and starts the PocketCloud engine (the first build takes a few minutes)

## Get started

```sh
git clone https://github.com/Decodx09/cloudlab.git
cd cloudlab
docker compose up -d      # builds and starts the engine on :4566
npm install
npm start
```

Open **http://localhost:4600**. The marketing site is a single file: `website/index.html`.

## Desktop app (macOS and Windows)

A double-click app: it asks once for permission to use Docker Desktop or OrbStack, starts the engine and opens the console. Quitting leaves your cloud running; **Cloud → Stop Cloud and Quit** shuts it down.

```sh
cd desktop
npm install
npm run dist        # → desktop/release/PocketCloud-<version>-arm64.dmg and PocketCloud-<version>-Setup.exe
```

The first `dist` builds the engine image for arm64 (Mac) and amd64 (Windows) and bundles one into each installer (needs Docker). `npm run dist:mac` / `dist:win` build one. Builds are unsigned until a Developer ID / code-signing certificate is configured.

**Licensing.** PocketCloud is free for 30 days, then sold through Dodo Payments (₹999 one-time, license key for up to 3 Macs). The app activates and validates keys with Dodo's public license endpoints, so no API key ships in it; it re-checks on launch and works offline for up to 30 days. Product, API and checkout URLs live in `desktop/license.mjs` and the website's buy script (test mode for now). Admin API keys go in `.env.local`, which is git-ignored.

## Try it

1. **VPC → Create VPC → VPC and more**: builds subnets, gateways and routes.
2. **EC2 → Launch instance**: Ubuntu, `t3.micro`. Open it and click **Connect** for a terminal.
3. Install a web server: `apt-get update && apt-get install -y nginx && service nginx start`
4. **EC2 → Create load balancer**: register the instance, then open the local endpoint shown (e.g. `http://localhost:8101`).

## Use the AWS CLI too

Same state as the console:

```sh
export AWS_ENDPOINT_URL=http://localhost:4566 AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=us-east-1
aws ec2 describe-instances
```

## Good to know

- Instances are capped at **t3.small** (2 vCPU, 2 GiB), max 5 per launch.
- Security groups, network ACLs and Network Firewall rules block traffic between instances, like on AWS (Network Firewall applies where a route table sends traffic to its endpoint; Suricata rule strings are stored but not enforced).
- Instances have no systemd, but `systemctl start|stop|restart|status|enable` work (mapped onto the service scripts, with a small reaper so restarts don't hang).
- `npm run dev` runs with hot reload (UI on `:4601`).

---

AWS, Amazon EC2 and Amazon VPC are trademarks of Amazon.com, Inc. or its affiliates. PocketCloud is an independent project and is not affiliated with or endorsed by Amazon.
