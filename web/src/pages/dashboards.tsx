import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ec2, elb, getJson, instancesFlat, nfw } from '../api';
import { Icon } from '../icons';
import { CATALOG, ResIcon, recentVisits } from '../catalog';
import { Container, SimpleTable, SplitButton, Status } from '../ui';

type Stat = [string, string, () => Promise<number>];

const count = (op: string, key: string, input: any = {}, filter?: (x: any) => boolean) => async () => {
  const r = (await ec2(op, input))[key] || [];
  return filter ? r.filter(filter).length : r.length;
};

function ResourcesPanel({ title, desc, items }: { title: string; desc: string; items: Stat[] }) {
  const [n, setN] = useState<Record<string, number | string>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setBusy(true);
    Promise.allSettled(items.map(([l, , f]) => f().then((x) => setN((o) => ({ ...o, [l]: x }))))).finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <Container title={title} desc={desc} actions={<button className="btn icon" title="Refresh" aria-label="Refresh" onClick={load}><Icon name={busy ? 'spinner' : 'refresh'} /></button>}>
      <div className="res-grid">
        {items.map(([l, to]) => (
          <Link key={l} to={to} className="res-cell"><span>{l}</span><b>{n[l] ?? '–'}</b></Link>
        ))}
      </div>
    </Container>
  );
}

function ZonesPanel() {
  const [zones, setZones] = useState<any[]>([]);
  useEffect(() => void ec2('DescribeAvailabilityZones').then((r) => setZones(r.AvailabilityZones || [])), []);
  return (
    <Container title="Zones">
      <SimpleTable rows={zones} cols={[['Zone name', (z: any) => z.ZoneName], ['Zone ID', (z: any) => z.ZoneId], ['State', (z: any) => <Status s={z.State} />]]} />
    </Container>
  );
}

function HealthPanel({ service }: { service: string }) {
  const [ok, setOk] = useState<boolean | null>(null);
  const check = useCallback(() => {
    setOk(null);
    getJson('/api/meta').then(() => ec2('DescribeRegions')).then(() => setOk(true)).catch(() => setOk(false));
  }, []);
  useEffect(() => {
    check();
  }, [check]);
  return (
    <Container title="Service health" actions={<button className="btn icon" title="Refresh" aria-label="Refresh" onClick={check}><Icon name="refresh" /></button>}>
      <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
        <div><div className="k">Region</div><div className="v">Local lab (us-east-1)</div></div>
        <div><div className="k">Status</div><div className="v">
          {ok === null ? <span className="status pend"><Icon name="spinner" />Checking</span>
            : ok ? <span className="status ok"><Icon name="status-positive" />{service} is operating normally.</span>
            : <span className="status bad"><Icon name="status-negative" />Can't reach the local AWS engine on localhost:4566.</span>}
        </div></div>
      </div>
    </Container>
  );
}

export function Ec2Dashboard() {
  const nav = useNavigate();
  return (
    <div className="page">
      <div className="page-head"><h1>EC2 Dashboard</h1></div>
      <div className="dash">
        <div className="dash-col">
          <ResourcesPanel title="Resources" desc="You are using the following Amazon EC2 resources in your local lab:" items={[
            ['Instances (running)', '/ec2/instances', async () => (await instancesFlat([{ Name: 'instance-state-name', Values: ['running'] }])).length],
            ['Elastic IPs', '/ec2/eips', count('DescribeAddresses', 'Addresses')],
            ['Instances', '/ec2/instances', async () => (await instancesFlat()).filter((i: any) => i.State?.Name !== 'terminated').length],
            ['Key pairs', '/ec2/key-pairs', count('DescribeKeyPairs', 'KeyPairs')],
            ['Load balancers', '/ec2/load-balancers', async () => ((await elb('DescribeLoadBalancers')).LoadBalancers || []).length],
            ['Target groups', '/ec2/target-groups', async () => ((await elb('DescribeTargetGroups')).TargetGroups || []).length],
            ['Security groups', '/ec2/security-groups', count('DescribeSecurityGroups', 'SecurityGroups')],
            ['Snapshots', '/ec2/snapshots', count('DescribeSnapshots', 'Snapshots', { OwnerIds: ['self'] })],
            ['Volumes', '/ec2/volumes', count('DescribeVolumes', 'Volumes')],
          ]} />
          <div className="grid2 equal">
            <Container
              title="Launch instance"
              desc="To get started, launch an EC2 instance: a real Linux server running on this machine."
              footer={<span className="muted" style={{ margin: 0 }}>Note: lab limit is t3.small (2 vCPU, 2 GiB) and 5 instances per launch.</span>}
              footerAlign="left"
            >
              <SplitButton
                label="Launch instance"
                onClick={() => nav('/ec2/launch')}
                items={[
                  { label: 'Launch instance', onClick: () => nav('/ec2/launch') },
                  { label: 'Create load balancer', onClick: () => nav('/ec2/create-lb') },
                  { label: 'Create VPC', onClick: () => nav('/vpc/create-vpc') },
                ]}
              />
            </Container>
            <HealthPanel service="This service" />
          </div>
          <Container title="Try an end-to-end load balancer">
            <ol className="steps">
              <li>Launch two Ubuntu instances in one VPC with user data <code>apt-get update && apt-get install -y nginx && hostname &gt; /var/www/html/index.html && service nginx start</code>.</li>
              <li>Create an Application Load Balancer with a new target group on port 80 and register both instances.</li>
              <li>Watch the targets turn <b>Healthy</b>, then open the load balancer's local endpoint and refresh to see round-robin.</li>
              <li>Stop one instance and watch it drop out of rotation.</li>
            </ol>
          </Container>
        </div>
        <div className="dash-col">
          <ZonesPanel />
          <Container title="Account attributes">
            <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
              <div><div className="k">Default VPC</div><div className="v"><Link to="/vpc/vpcs?q=vpc-default">vpc-default-us-east-1</Link></div></div>
              <div><div className="k">API endpoint</div><div className="v">http://localhost:4566</div></div>
              <div><div className="k">Instance limit</div><div className="v">t3.small, 5 per launch</div></div>
            </div>
          </Container>
        </div>
      </div>
    </div>
  );
}

export function VpcDashboard() {
  const nav = useNavigate();
  return (
    <div className="page">
      <div className="page-head"><h1>VPC dashboard</h1></div>
      <div className="dash">
        <div className="dash-col">
          <ResourcesPanel title="Resources by Region" desc="You are using the following VPC resources in your local lab:" items={[
            ['VPCs', '/vpc/vpcs', count('DescribeVpcs', 'Vpcs')],
            ['Subnets', '/vpc/subnets', count('DescribeSubnets', 'Subnets')],
            ['Route tables', '/vpc/route-tables', count('DescribeRouteTables', 'RouteTables')],
            ['Internet gateways', '/vpc/igws', count('DescribeInternetGateways', 'InternetGateways')],
            ['Egress-only IGWs', '/vpc/eigws', count('DescribeEgressOnlyInternetGateways', 'EgressOnlyInternetGateways')],
            ['DHCP option sets', '/vpc/dhcp', count('DescribeDhcpOptions', 'DhcpOptions')],
            ['Elastic IPs', '/vpc/eips', count('DescribeAddresses', 'Addresses')],
            ['Endpoints', '/vpc/endpoints', count('DescribeVpcEndpoints', 'VpcEndpoints')],
            ['NAT gateways', '/vpc/nat', count('DescribeNatGateways', 'NatGateways', {}, (n) => n.State !== 'deleted')],
            ['Peering connections', '/vpc/peering', count('DescribeVpcPeeringConnections', 'VpcPeeringConnections')],
            ['Network ACLs', '/vpc/nacls', count('DescribeNetworkAcls', 'NetworkAcls')],
            ['Security groups', '/vpc/security-groups', count('DescribeSecurityGroups', 'SecurityGroups')],
            ['Network Firewalls', '/vpc/firewalls', async () => ((await nfw('ListFirewalls')).Firewalls || []).length],
            ['Firewall policies', '/vpc/firewall-policies', async () => ((await nfw('ListFirewallPolicies')).FirewallPolicies || []).length],
            ['Firewall rule groups', '/vpc/rule-groups', async () => ((await nfw('ListRuleGroups')).RuleGroups || []).length],
          ]} />
          <Container title="Practice ideas">
            <ol className="steps">
              <li>Use <b>Create VPC → VPC and more</b> to build a 2-AZ VPC with public and private subnets, then open its resource map.</li>
              <li>Build one by hand: VPC → subnets → internet gateway → route table with <code>0.0.0.0/0 → igw</code> → associate.</li>
              <li>Peer two VPCs, add routes on both sides, and try overlapping CIDRs to see the error.</li>
              <li>Tighten a network ACL: deny a port at rule 90, ahead of an allow at rule 100.</li>
            </ol>
          </Container>
        </div>
        <div className="dash-col">
          <Container title="Create VPC" desc="Launch a VPC with subnets, gateways and routes in one step.">
            <button className="btn primary" onClick={() => nav('/vpc/create-vpc')}>Create VPC</button>
          </Container>
          <HealthPanel service="Amazon VPC" />
        </div>
      </div>
    </div>
  );
}

function LabHealth() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    Promise.all([instancesFlat(), getJson('/api/lb-plane'), elb('DescribeLoadBalancers')]).then(([i, p, l]) => setD({
      running: i.filter((x: any) => x.State?.Name === 'running').length,
      stopped: i.filter((x: any) => x.State?.Name === 'stopped').length,
      lbs: (l.LoadBalancers || []).length,
      active: Object.values(p.loadBalancers).filter((x: any) => x.state === 'active').length,
      unhealthy: Object.values(p.targetHealth).flatMap((t: any) => Object.values(t)).filter((h: any) => h.state === 'unhealthy').length,
    })).catch(() => setD(false));
  }, []);
  const m = (l: string, n: React.ReactNode, sub: string) => <div className="metric"><div className="l">{l}</div><div className="n">{n}<small>{sub}</small></div></div>;
  return (
    <Container title="Lab health" footer={<Link to="/ec2/instances">Go to instances</Link>}>
      {d === null ? <p className="muted"><Icon name="spinner" /> Loading</p> : d === false ? <span className="status bad"><Icon name="status-negative" />Lab engine unreachable</span> : <>
        {m('Running instances', d.running, `${d.stopped} stopped`)}
        {m('Load balancer nodes', `${d.active}/${d.lbs}`, 'active')}
        {m('Unhealthy targets', d.unhealthy, 'right now')}
      </>}
    </Container>
  );
}

export function Home() {
  const [showAll, setShowAll] = useState(false);
  const recent = recentVisits();
  const featured = CATALOG.filter((c) => ['/ec2', '/vpc', '/ec2/instances', '/ec2/load-balancers', '/vpc/subnets', '/vpc/security-groups', '/vpc/route-tables', '/vpc/firewalls'].includes(c.to));
  const items = showAll ? CATALOG : recent.length ? recent : featured;
  return (
    <div className="page" style={{ maxWidth: 1400 }}>
      <div className="page-head">
        <h1>Console Home</h1>
        <div className="row"><Link className="btn" to="/ec2/launch">Launch instance</Link><Link className="btn primary" to="/vpc/create-vpc">Create VPC</Link></div>
      </div>
      <div className="home-grid">
        <Container
          title={showAll ? `All services (${CATALOG.length})` : recent.length ? 'Recently visited' : 'Get started'}
          actions={<button className="btn" onClick={() => setShowAll(!showAll)}>{showAll ? 'Recently visited' : 'All services'}</button>}
        >
          <div className="recent" style={{ gridTemplateRows: `repeat(${Math.ceil(items.length / 2)}, auto)` }}>
            {items.map((c) => (
              <div key={c.to} className="recent-item">
                <ResIcon glyph={c.glyph} family={c.family} />
                <div style={{ minWidth: 0 }}><Link to={c.to}>{c.label}</Link><small>{c.svc === 'EC2' && c.to !== '/ec2' ? 'EC2 · ' : c.svc === 'VPC' && c.to !== '/vpc' ? 'VPC · ' : ''}{c.desc}</small></div>
              </div>
            ))}
          </div>
        </Container>
        <LabHealth />
      </div>
      <Container title="Welcome to CloudLab" desc="A local practice console for core AWS networking and compute.">
        <div className="grid3">
          <div><h3 style={{ fontSize: 16 }}>Real APIs</h3><p className="muted">Every action is a real AWS API call against the local engine, so the console, aws CLI and Terraform share the same state.</p></div>
          <div><h3 style={{ fontSize: 16 }}>Real compute</h3><p className="muted">Instances are containers sized to their type, with a browser terminal and live metrics.</p></div>
          <div><h3 style={{ fontSize: 16 }}>Real traffic</h3><p className="muted">Load balancers run HAProxy inside the VPC with real health checks and routing rules.</p></div>
        </div>
      </Container>
    </div>
  );
}
