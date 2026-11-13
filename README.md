# CloudLab

A local, AWS-console-style practice environment for **VPC** and **EC2**, backed by
[Floci](http://localhost:4566) (AWS API emulator) and Docker.

```
npm start            # build UI + serve on http://localhost:4600
npm run dev          # hot reload: UI on :4601, API on :4600
```

Requires Floci on `localhost:4566` (override with `FLOCI_ENDPOINT`) and the Docker socket.

## What's real

| Piece | How |
|---|---|
| Every resource | Created through the real AWS APIs on Floci, so the console, `aws` CLI and Terraform all see the same state (`. ~/floci/env.sh`). |
| EC2 instances | Real containers per instance (vCPU and memory set by instance type), attached to a Docker network per VPC with their private IP. User data runs on first boot. |
| Instance Connect | Browser terminal (xterm.js over WebSocket into the container). |
| Monitoring | Live CPU, memory and network from the container. |
| ALB / NLB | `server/lbplane.mjs` runs one HAProxy container per load balancer inside the VPC network. Listeners are published on `localhost:81xx`. Path, host, method and source-IP rules, plus fixed responses, redirects and real health checks. Target health in the console comes from those checks. |
| Lab limits | `RunInstances` and `ModifyInstanceAttribute` are rejected above t3.small (2 vCPU, 2 GiB), and at most 5 instances per launch. See `ALLOWED_TYPES` in `server/index.mjs`. |

## Control plane only (for now)

Security group rules, network ACLs, route tables, NAT and IGW routing, and Network Firewall
are validated and stored with AWS semantics, but they aren't enforced on container traffic.

## Floci workaround

Floci's metadata proxy binds `169.254.169.254:80` inside each instance, which blocks any web
server on `0.0.0.0:80`. `server/agent.mjs` swaps it for an equivalent iptables DNAT rule
(from a helper container in the instance's network namespace) once the instance boots.
Metadata keeps working and nginx can listen on port 80 as usual.
