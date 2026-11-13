# CloudLab

A local AWS console for practicing VPC and EC2: real instances, real load balancers, nothing in the cloud.

## Requirements

- Docker Desktop
- Node.js 20+
- [Floci](https://hub.docker.com/r/floci/floci) on `localhost:4566` (the local AWS API engine)

## Get started

**1. Start Floci**

```yaml
# compose.yaml
services:
  floci:
    image: floci/floci:2.4.0
    ports: ["127.0.0.1:4566:4566"]
    volumes: ["/var/run/docker.sock:/var/run/docker.sock"]
```

```sh
docker compose up -d
```

**2. Run CloudLab**

```sh
git clone https://github.com/Decodx09/cloudlab.git
cd cloudlab
npm install
npm start
```

Open **http://localhost:4600**.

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
