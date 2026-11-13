# CloudLab

Your own cloud, on your laptop. An AWS-compatible console for practicing VPC and EC2: real instances, real load balancers, nothing billed.

## Requirements

- Docker Desktop
- Node.js 20+
- Nothing else: `docker compose up -d` builds and starts the CloudLab engine (the first build takes a few minutes)

## Get started

```sh
git clone https://github.com/Decodx09/cloudlab.git
cd cloudlab
docker compose up -d      # builds and starts the engine on :4566
npm install
npm start
```

Open **http://localhost:4600**. The marketing site is a single file: `website/index.html`.

## Desktop app (macOS)

A double-click app: it asks once for permission to use Docker Desktop or OrbStack, starts the engine and opens the console. Quitting leaves your cloud running; **Cloud → Stop Cloud and Quit** shuts it down.

```sh
cd desktop
npm install
npm run dist        # → desktop/release/CloudLab-1.0.0-arm64.dmg
```

The first `dist` builds the engine image and bundles it (needs Docker). Builds are unsigned until a Developer ID is configured.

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
- Security groups, NACLs, routing and Network Firewall rules are stored and validated but **not enforced** on traffic.
- Instances have no systemd, but `systemctl start|stop|restart|status|enable` work (mapped onto the service scripts, with a small reaper so restarts don't hang).
- `npm run dev` runs with hot reload (UI on `:4601`).

---

AWS, Amazon EC2 and Amazon VPC are trademarks of Amazon.com, Inc. or its affiliates. CloudLab is an independent project and is not affiliated with or endorsed by Amazon.
