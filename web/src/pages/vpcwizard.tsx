import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ec2, nameTags } from '../api';
import { carve } from '../options';
import { Container, useUI, Alert, Select } from '../ui';

export function CreateVpcWizard() {
  const ui = useUI();
  const nav = useNavigate();
  const [azList, setAzList] = useState<string[]>([]);
  const [f, setF] = useState({ mode: 'more', name: 'project', cidr: '10.0.0.0/16', tenancy: 'default', azs: 2, pub: 2, priv: 2, nat: 'none', s3: true, dnsHost: true, dnsRes: true });
  const [log, setLog] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  useEffect(() => void ec2('DescribeAvailabilityZones').then((r) => setAzList((r.AvailabilityZones || []).map((z: any) => z.ZoneName))), []);

  const azs = azList.slice(0, f.azs);
  const n = (s: string) => `${f.name}-${s}`;
  const pubCidrs = carve(f.cidr, 20, f.pub, 0);
  const privCidrs = carve(f.cidr, 20, f.priv, 8);
  const plan = {
    pub: pubCidrs.map((c, i) => ({ cidr: c, az: azs[i % azs.length], name: n(`subnet-public${i + 1}-${azs[i % azs.length]}`) })),
    priv: privCidrs.map((c, i) => ({ cidr: c, az: azs[i % azs.length], name: n(`subnet-private${i + 1}-${azs[i % azs.length]}`) })),
  };
  const natCount = f.nat === 'none' || !f.pub ? 0 : f.nat === '1az' ? 1 : Math.min(azs.length, f.pub);

  const create = async () => {
    setBusy(true);
    setErr('');
    setLog([]);
    const step = (s: string) => setLog((l) => [...l, s]);
    try {
      step('Create VPC');
      const vpc = (await ec2('CreateVpc', { CidrBlock: f.cidr, InstanceTenancy: f.tenancy, TagSpecifications: nameTags('vpc', f.mode === 'more' ? n('vpc') : f.name) })).Vpc;
      const VpcId = vpc.VpcId;
      step(`Enable DNS hostnames / resolution · ${VpcId}`);
      await ec2('ModifyVpcAttribute', { VpcId, EnableDnsSupport: { Value: f.dnsRes } });
      await ec2('ModifyVpcAttribute', { VpcId, EnableDnsHostnames: { Value: f.dnsHost } });
      if (f.mode === 'only') {
        ui.flash('success', `Created ${VpcId}`);
        return nav('/vpc/vpcs');
      }
      const pubIds: string[] = [];
      const privIds: { id: string; az: string }[] = [];
      for (const s of plan.pub) {
        step(`Create subnet ${s.name} (${s.cidr})`);
        const id = (await ec2('CreateSubnet', { VpcId, CidrBlock: s.cidr, AvailabilityZone: s.az, TagSpecifications: nameTags('subnet', s.name) })).Subnet.SubnetId;
        await ec2('ModifySubnetAttribute', { SubnetId: id, MapPublicIpOnLaunch: { Value: true } });
        pubIds.push(id);
      }
      for (const s of plan.priv) {
        step(`Create subnet ${s.name} (${s.cidr})`);
        privIds.push({ id: (await ec2('CreateSubnet', { VpcId, CidrBlock: s.cidr, AvailabilityZone: s.az, TagSpecifications: nameTags('subnet', s.name) })).Subnet.SubnetId, az: s.az });
      }
      if (pubIds.length) {
        step('Create internet gateway');
        const igw = (await ec2('CreateInternetGateway', { TagSpecifications: nameTags('internet-gateway', n('igw')) })).InternetGateway.InternetGatewayId;
        await ec2('AttachInternetGateway', { InternetGatewayId: igw, VpcId });
        step('Create public route table');
        const rt = (await ec2('CreateRouteTable', { VpcId, TagSpecifications: nameTags('route-table', n('rtb-public')) })).RouteTable.RouteTableId;
        await ec2('CreateRoute', { RouteTableId: rt, DestinationCidrBlock: '0.0.0.0/0', GatewayId: igw });
        for (const s of pubIds) await ec2('AssociateRouteTable', { RouteTableId: rt, SubnetId: s });
      }
      const nats: { id: string; az: string }[] = [];
      for (let i = 0; i < natCount; i++) {
        step(`Allocate Elastic IP + create NAT gateway ${i + 1}`);
        const eip = (await ec2('AllocateAddress', { Domain: 'vpc', TagSpecifications: nameTags('elastic-ip', n(`eip-${azs[i]}`)) })).AllocationId;
        const nat = (await ec2('CreateNatGateway', { SubnetId: pubIds[i], AllocationId: eip, TagSpecifications: nameTags('natgateway', n(`nat-public${i + 1}-${azs[i]}`)) })).NatGateway.NatGatewayId;
        nats.push({ id: nat, az: plan.pub[i].az });
      }
      const privRts: string[] = [];
      for (const [i, s] of privIds.entries()) {
        step(`Create private route table ${i + 1}`);
        const rt = (await ec2('CreateRouteTable', { VpcId, TagSpecifications: nameTags('route-table', n(`rtb-private${i + 1}-${s.az}`)) })).RouteTable.RouteTableId;
        const nat = nats.find((x) => x.az === s.az) || nats[0];
        if (nat) await ec2('CreateRoute', { RouteTableId: rt, DestinationCidrBlock: '0.0.0.0/0', NatGatewayId: nat.id });
        await ec2('AssociateRouteTable', { RouteTableId: rt, SubnetId: s.id });
        privRts.push(rt);
      }
      if (f.s3 && privRts.length) {
        step('Create S3 gateway endpoint');
        await ec2('CreateVpcEndpoint', { VpcId, ServiceName: 'com.amazonaws.us-east-1.s3', VpcEndpointType: 'Gateway', RouteTableIds: privRts, TagSpecifications: nameTags('vpc-endpoint', n('vpce-s3')) });
      }
      ui.flash('success', `Created ${VpcId} with ${pubIds.length + privIds.length} subnets`);
      nav(`/vpc/vpcs?q=${VpcId}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  const Opt = ({ k, v, label }: { k: keyof typeof f; v: any; label: string }) => (
    <button className={`card-opt ${f[k] === v ? 'on' : ''}`} onClick={() => set({ [k]: v } as any)}><b>{label}</b></button>
  );

  return (
    <div className="page">
      <div className="page-head"><div><h1>Create VPC</h1><p className="muted">A VPC is an isolated portion of the cloud populated by subnets, gateways and routes.</p></div></div>
      <div className="wizard">
        <div>
          <Container title="VPC settings">
            <div className="field"><span>Resources to create</span>
              <div className="cards"><Opt k="mode" v="only" label="VPC only" /><Opt k="mode" v="more" label="VPC and more" /></div>
            </div>
            <label className="field"><span>{f.mode === 'more' ? 'Name tag auto-generation' : 'Name tag'}</span><input value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
            <label className="field"><span>IPv4 CIDR block</span><small>/16 to /28. Subnets are carved as /20s.</small><input value={f.cidr} onChange={(e) => set({ cidr: e.target.value })} /></label>
            <label className="field"><span>Tenancy</span><Select value={f.tenancy} onChange={(e) => set({ tenancy: e.target.value })}><option value="default">Default</option><option value="dedicated">Dedicated</option></Select></label>
            {f.mode === 'more' && (
              <>
                <div className="field"><span>Number of Availability Zones (AZs)</span><div className="cards">{[1, 2, 3].map((x) => <Opt key={x} k="azs" v={x} label={String(x)} />)}</div></div>
                <div className="field"><span>Number of public subnets</span><div className="cards">{[0, f.azs, f.azs * 2].filter((x, i, a) => a.indexOf(x) === i).map((x) => <Opt key={x} k="pub" v={x} label={String(x)} />)}</div></div>
                <div className="field"><span>Number of private subnets</span><div className="cards">{[0, f.azs, f.azs * 2].filter((x, i, a) => a.indexOf(x) === i).map((x) => <Opt key={x} k="priv" v={x} label={String(x)} />)}</div></div>
                <div className="field"><span>NAT gateways</span><div className="cards"><Opt k="nat" v="none" label="None" /><Opt k="nat" v="1az" label="In 1 AZ" /><Opt k="nat" v="peraz" label="1 per AZ" /></div></div>
                <label className="check"><input type="checkbox" checked={f.s3} onChange={(e) => set({ s3: e.target.checked })} /> S3 Gateway VPC endpoint</label>
              </>
            )}
            <label className="check"><input type="checkbox" checked={f.dnsHost} onChange={(e) => set({ dnsHost: e.target.checked })} /> Enable DNS hostnames</label>
            <label className="check"><input type="checkbox" checked={f.dnsRes} onChange={(e) => set({ dnsRes: e.target.checked })} /> Enable DNS resolution</label>
          </Container>
        </div>
        <div className="summary">
          <Container title="Preview">
            <div className="pv-sec">
              <div className="pv-h">VPC</div>
              <div className="pv-row"><span>{f.mode === 'more' ? n('vpc') : f.name}</span><code>{f.cidr}</code></div>
            </div>
            {f.mode === 'more' && (
              <>
                <div className="pv-sec">
                  <div className="pv-h">Subnets ({plan.pub.length + plan.priv.length})</div>
                  {[...plan.pub, ...plan.priv].map((s) => (
                    <div key={s.name} className="pv-row"><span title={s.name}>{s.name.replace(`${f.name}-subnet-`, '')}</span><code>{s.cidr}</code></div>
                  ))}
                  {!plan.pub.length && !plan.priv.length && <div className="pv-row muted">None</div>}
                </div>
                <div className="pv-sec">
                  <div className="pv-h">Route tables</div>
                  {[plan.pub.length ? n('rtb-public') : '', ...plan.priv.map((s, i) => n(`rtb-private${i + 1}-${s.az}`))].filter(Boolean).map((r) => <div key={r} className="pv-row"><span>{r}</span></div>)}
                </div>
                <div className="pv-sec">
                  <div className="pv-h">Network connections</div>
                  {[plan.pub.length ? `${n('igw')}` : '', natCount ? `${natCount} NAT gateway${natCount > 1 ? 's' : ''}` : '', f.s3 && plan.priv.length ? n('vpce-s3') : ''].filter(Boolean).map((r) => <div key={r} className="pv-row"><span>{r}</span></div>)}
                  {!plan.pub.length && !(f.s3 && plan.priv.length) && <div className="pv-row muted">None</div>}
                </div>
              </>
            )}
            {log.length > 0 && <Alert type="info">{log.map((l, i) => <div key={i}>{l}</div>)}</Alert>}
            {err && <Alert type="error">{err}</Alert>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn link" onClick={() => nav('/vpc/vpcs')}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create VPC'}</button>
            </div>
          </Container>
        </div>
      </div>
    </div>
  );
}
