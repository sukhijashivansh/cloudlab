import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ec2, elb, instancesFlat, nameOf, nameTags, nfw } from '../api';
import { deleteAction, renameAction } from '../common';
import { azOptions, eipOptions, subnetOptions, vpcOptions } from '../options';
import { Container, Copy, KV, Modal, ResourcePage, RLink, SimpleTable, Status, Tabs, tagsTable, useUI, Alert, Select } from '../ui';

const vpcLink = (id?: string) => (id ? <RLink to={`/vpc/vpcs?q=${id}`}>{id}</RLink> : '-');
const subnetLink = (id?: string) => (id ? <RLink to={`/vpc/subnets?q=${id}`}>{id}</RLink> : '-');

/* ---------------- VPCs ---------------- */

export function Vpcs() {
  const ui = useUI();
  const nav = useNavigate();
  return (
    <ResourcePage<any>
      title="Your VPCs"
      load={async () => (await ec2('DescribeVpcs')).Vpcs || []}
      rowKey={(v) => v.VpcId}
      cols={[
        { h: 'Name', r: (v) => nameOf(v) || '-' },
        { h: 'VPC ID', r: (v) => <Copy text={v.VpcId} /> },
        { h: 'State', r: (v) => <Status s={v.State} /> },
        { h: 'IPv4 CIDR', r: (v) => v.CidrBlock },
        { h: 'DHCP option set', r: (v) => v.DhcpOptionsId },
        { h: 'Tenancy', r: (v) => v.InstanceTenancy },
        { h: 'Default VPC', r: (v) => (v.IsDefault ? 'Yes' : 'No') },
      ]}
      create={{ label: 'Create VPC', run: () => nav('/vpc/create-vpc') }}
      actions={[
        {
          label: 'Edit VPC settings',
          enabled: (s) => s.length === 1,
          run: async ([v]) => {
            const [h, r] = await Promise.all([
              ec2('DescribeVpcAttribute', { VpcId: v.VpcId, Attribute: 'enableDnsHostnames' }),
              ec2('DescribeVpcAttribute', { VpcId: v.VpcId, Attribute: 'enableDnsSupport' }),
            ]);
            return ui.form({
              title: `Edit VPC settings · ${v.VpcId}`,
              submit: 'Save',
              fields: [
                { k: 'dhcp', label: 'DHCP option set', type: 'select', def: v.DhcpOptionsId, options: async () => ((await ec2('DescribeDhcpOptions')).DhcpOptions || []).map((d: any) => ({ value: d.DhcpOptionsId, label: d.DhcpOptionsId })) },
                { k: 'support', label: 'Enable DNS resolution', type: 'checkbox', def: r.EnableDnsSupport?.Value },
                { k: 'hostnames', label: 'Enable DNS hostnames', type: 'checkbox', def: h.EnableDnsHostnames?.Value },
              ],
              run: async (x) => {
                await ec2('ModifyVpcAttribute', { VpcId: v.VpcId, EnableDnsSupport: { Value: x.support } });
                await ec2('ModifyVpcAttribute', { VpcId: v.VpcId, EnableDnsHostnames: { Value: x.hostnames } });
                if (x.dhcp && x.dhcp !== v.DhcpOptionsId) await ec2('AssociateDhcpOptions', { VpcId: v.VpcId, DhcpOptionsId: x.dhcp });
              },
            }).then((ok) => ok && 'VPC settings saved');
          },
        },
        {
          label: 'Edit CIDRs',
          enabled: (s) => s.length === 1,
          run: ([v]) =>
            ui.form({
              title: `Add IPv4 CIDR · ${v.VpcId}`,
              submit: 'Add CIDR',
              intro: `Current: ${(v.CidrBlockAssociationSet || []).map((c: any) => c.CidrBlock).join(', ')}`,
              fields: [{ k: 'cidr', label: 'IPv4 CIDR', required: true, placeholder: '10.1.0.0/16' }],
              run: (x) => ec2('AssociateVpcCidrBlock', { VpcId: v.VpcId, CidrBlock: x.cidr }),
            }).then((ok) => ok && 'CIDR associated'),
        },
        renameAction(ui, (v: any) => v.VpcId),
        {
          label: 'Delete VPC',
          enabled: (s) => s.length === 1,
          run: async ([v]) => {
            const plan = await planVpcDelete(v.VpcId);
            if (plan.blockers.length) {
              await ui.confirm('Delete VPC', <Alert type="warn">{plan.blockers.map((b) => <div key={b}>{b}</div>)}</Alert>);
              return;
            }
            const ok = await ui.confirm(`Delete VPC ${v.VpcId}`, <>
              <p>The following resources are deleted together with the VPC:</p>
              <ul>{plan.summary.map((x) => <li key={x}>{x}</li>)}</ul>
              <p className="muted">Elastic IPs used by NAT gateways stay allocated, release them from Elastic IPs.</p>
            </>, 'Delete');
            if (!ok) return;
            await deleteVpcCascade(v.VpcId, plan);
            return `Deleted ${v.VpcId} and its resources`;
          },
        },
      ]}
      detailTitle={(v) => `${v.VpcId}${nameOf(v) ? ` / ${nameOf(v)}` : ''}`}
      detail={(v) => (
        <Tabs tabs={[
          ['Details', <KV key="d" cols={4} items={[
            ['VPC ID', <Copy text={v.VpcId} />], ['State', <Status s={v.State} />], ['IPv4 CIDR', v.CidrBlock], ['Tenancy', v.InstanceTenancy],
            ['DHCP option set', v.DhcpOptionsId], ['Default VPC', v.IsDefault ? 'Yes' : 'No'], ['Owner ID', v.OwnerId],
            ['IPv6 CIDR', (v.Ipv6CidrBlockAssociationSet || []).map((c: any) => c.Ipv6CidrBlock).join(', ')],
          ]} />],
          ['Resource map', <ResourceMap key={v.VpcId} vpcId={v.VpcId} />],
          ['CIDRs', <SimpleTable key="c" rows={v.CidrBlockAssociationSet || []} cols={[['CIDR', (c: any) => c.CidrBlock], ['Status', (c: any) => <Status s={c.CidrBlockState?.State} />], ['Association ID', (c: any) => c.AssociationId]]} />],
          ['Tags', tagsTable(v.Tags)],
        ]} />
      )}
    />
  );
}

/* What deleting a VPC takes with it, the way the console does it. */
async function planVpcDelete(vpcId: string) {
  const f = [{ Name: 'vpc-id', Values: [vpcId] }];
  const [inst, lbs, subnets, rts, igws, eigws, nats, eps, pcx, acls, sgs] = await Promise.all([
    instancesFlat(f),
    elb('DescribeLoadBalancers').then((r) => (r.LoadBalancers || []).filter((l: any) => l.VpcId === vpcId)),
    ec2('DescribeSubnets', { Filters: f }).then((r) => r.Subnets || []),
    ec2('DescribeRouteTables', { Filters: f }).then((r) => r.RouteTables || []),
    ec2('DescribeInternetGateways', { Filters: [{ Name: 'attachment.vpc-id', Values: [vpcId] }] }).then((r) => r.InternetGateways || []),
    ec2('DescribeEgressOnlyInternetGateways').then((r) => (r.EgressOnlyInternetGateways || []).filter((g: any) => g.Attachments?.some((a: any) => a.VpcId === vpcId))),
    ec2('DescribeNatGateways', { Filter: f }).then((r) => (r.NatGateways || []).filter((n: any) => !['deleted', 'deleting'].includes(n.State))),
    ec2('DescribeVpcEndpoints', { Filters: f }).then((r) => r.VpcEndpoints || []),
    ec2('DescribeVpcPeeringConnections').then((r) => (r.VpcPeeringConnections || []).filter((p: any) => !['deleted', 'rejected', 'failed'].includes(p.Status?.Code) && (p.RequesterVpcInfo?.VpcId === vpcId || p.AccepterVpcInfo?.VpcId === vpcId))),
    ec2('DescribeNetworkAcls', { Filters: f }).then((r) => (r.NetworkAcls || []).filter((n: any) => !n.IsDefault)),
    ec2('DescribeSecurityGroups', { Filters: f }).then((r) => (r.SecurityGroups || []).filter((g: any) => g.GroupName !== 'default')),
  ]);
  const live = inst.filter((i: any) => !['terminated'].includes(i.State?.Name));
  const blockers = [
    ...(live.length ? [`Terminate the ${live.length} instance(s) in this VPC first: ${live.map((i: any) => i.InstanceId).join(', ')}.`] : []),
    ...(lbs.length ? [`Delete the load balancer(s) in this VPC first: ${lbs.map((l: any) => l.LoadBalancerName).join(', ')}.`] : []),
  ];
  const rtsToDelete = rts.filter((r: any) => !r.Associations?.some((a: any) => a.Main));
  const n = (k: number, what: string) => (k ? [`${k} ${what}${k === 1 ? '' : 's'}`] : []);
  const summary = [
    ...n(subnets.length, 'subnet'), ...n(rtsToDelete.length, 'route table'), ...n(igws.length, 'internet gateway'), ...n(eigws.length, 'egress-only internet gateway'),
    ...n(nats.length, 'NAT gateway'), ...n(eps.length, 'VPC endpoint'), ...n(pcx.length, 'peering connection'), ...n(acls.length, 'network ACL'), ...n(sgs.length, 'security group'),
    'The VPC itself, with its main route table, default network ACL and default security group',
  ];
  return { blockers, summary, subnets, rts: rtsToDelete, igws, eigws, nats, eps, pcx, acls, sgs };
}

async function deleteVpcCascade(vpcId: string, p: Awaited<ReturnType<typeof planVpcDelete>>) {
  if (p.eps.length) await ec2('DeleteVpcEndpoints', { VpcEndpointIds: p.eps.map((e: any) => e.VpcEndpointId) });
  for (const x of p.nats) await ec2('DeleteNatGateway', { NatGatewayId: x.NatGatewayId });
  for (let i = 0; i < 30 && p.nats.length; i++) {
    const left = ((await ec2('DescribeNatGateways', { Filter: [{ Name: 'vpc-id', Values: [vpcId] }] })).NatGateways || []).filter((n: any) => n.State !== 'deleted');
    if (!left.length) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  for (const x of p.pcx) await ec2('DeleteVpcPeeringConnection', { VpcPeeringConnectionId: x.VpcPeeringConnectionId });
  for (const g of p.igws) {
    await ec2('DetachInternetGateway', { InternetGatewayId: g.InternetGatewayId, VpcId: vpcId });
    await ec2('DeleteInternetGateway', { InternetGatewayId: g.InternetGatewayId });
  }
  for (const g of p.eigws) await ec2('DeleteEgressOnlyInternetGateway', { EgressOnlyInternetGatewayId: g.EgressOnlyInternetGatewayId });
  for (const s of p.subnets) await ec2('DeleteSubnet', { SubnetId: s.SubnetId });
  for (const r of p.rts) await ec2('DeleteRouteTable', { RouteTableId: r.RouteTableId });
  for (const a of p.acls) await ec2('DeleteNetworkAcl', { NetworkAclId: a.NetworkAclId });
  // Groups can reference each other, so empty them all before deleting any.
  for (const g of p.sgs) {
    if (g.IpPermissions?.length) await ec2('RevokeSecurityGroupIngress', { GroupId: g.GroupId, IpPermissions: g.IpPermissions });
    if (g.IpPermissionsEgress?.length) await ec2('RevokeSecurityGroupEgress', { GroupId: g.GroupId, IpPermissions: g.IpPermissionsEgress });
  }
  for (const g of p.sgs) await ec2('DeleteSecurityGroup', { GroupId: g.GroupId });
  await ec2('DeleteVpc', { VpcId: vpcId });
}

export function ResourceMap({ vpcId }: { vpcId: string }) {
  const ui = useUI();
  const [d, setD] = useState<any>(null);
  const [version, setVersion] = useState(0);
  const respond = async (id: string, accept: boolean) => {
    try {
      await ec2(accept ? 'AcceptVpcPeeringConnection' : 'RejectVpcPeeringConnection', { VpcPeeringConnectionId: id });
      ui.flash('success', accept ? `Accepted ${id}. Add routes in both VPCs to send traffic through it.` : `Rejected ${id}`);
      setVersion((v) => v + 1);
    } catch (e: any) {
      ui.flash('error', e.message);
    }
  };
  useEffect(() => {
    const f = [{ Name: 'vpc-id', Values: [vpcId] }];
    Promise.all([
      ec2('DescribeSubnets', { Filters: f }),
      ec2('DescribeRouteTables', { Filters: f }),
      ec2('DescribeInternetGateways', { Filters: [{ Name: 'attachment.vpc-id', Values: [vpcId] }] }),
      ec2('DescribeNatGateways', { Filter: f }),
      ec2('DescribeVpcEndpoints', { Filters: f }),
      ec2('DescribeVpcPeeringConnections'),
      instancesFlat(f),
    ]).then(([s, r, i, n, e, p, inst]) => setD({
      subnets: s.Subnets || [], rts: r.RouteTables || [], igws: i.InternetGateways || [],
      nats: (n.NatGateways || []).filter((x: any) => x.State !== 'deleted'), eps: e.VpcEndpoints || [],
      pcx: (p.VpcPeeringConnections || []).filter((x: any) => x.RequesterVpcInfo?.VpcId === vpcId || x.AccepterVpcInfo?.VpcId === vpcId),
      inst,
    }));
  }, [vpcId, version]);
  const rtFor = (sid: string) => d.rts.find((r: any) => r.Associations?.some((a: any) => a.SubnetId === sid)) || d.rts.find((r: any) => r.Associations?.some((a: any) => a.Main));
  const isPublic = (rt: any) => rt?.Routes?.some((r: any) => r.GatewayId?.startsWith('igw-'));

  // What connects to what, left to right: VPC → subnet → route table → gateway it routes to.
  const edges = useMemo(() => {
    if (!d) return [] as [string, string][];
    const gws = new Set<string>([
      ...d.igws.map((g: any) => g.InternetGatewayId), ...d.nats.map((g: any) => g.NatGatewayId),
      ...d.eps.map((g: any) => g.VpcEndpointId), ...d.pcx.map((g: any) => g.VpcPeeringConnectionId),
    ]);
    const e: [string, string][] = [];
    for (const s of d.subnets) {
      e.push([vpcId, s.SubnetId]);
      const rt = rtFor(s.SubnetId);
      if (rt) e.push([s.SubnetId, rt.RouteTableId]);
    }
    for (const r of d.rts) {
      const targets = new Set<string>();
      for (const x of r.Routes || []) for (const t of [x.GatewayId, x.NatGatewayId, x.VpcPeeringConnectionId]) if (t && gws.has(t)) targets.add(t);
      for (const ep of d.eps) if (ep.RouteTableIds?.includes(r.RouteTableId)) targets.add(ep.VpcEndpointId);
      for (const t of targets) e.push([r.RouteTableId, t]);
    }
    return e;
  }, [d, vpcId]);

  // Hovering a node lights its whole path: everything upstream of it and everything downstream.
  const [hover, setHover] = useState<string | null>(null);
  const lit = useMemo(() => {
    if (!hover) return null;
    const on = new Set([hover]);
    const walk = (n: string, back: boolean) => {
      for (const [a, b] of edges) {
        const [from, to] = back ? [b, a] : [a, b];
        if (from === n && !on.has(to)) (on.add(to), walk(to, back));
      }
    };
    walk(hover, true);
    walk(hover, false);
    return on;
  }, [hover, edges]);

  // Lines are drawn from measured node positions, so redraw whenever the map changes size.
  const wrap = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<{ a: string; b: string; d: string; x1: number; y1: number; x2: number; y2: number }[]>([]);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const draw = () => {
      const box = el.getBoundingClientRect();
      const at = (id: string) => el.querySelector(`[data-node="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      setLines(edges.flatMap(([a, b]) => {
        const r1 = at(a), r2 = at(b);
        if (!r1 || !r2) return [];
        const x1 = r1.right - box.left, y1 = r1.top + r1.height / 2 - box.top;
        const x2 = r2.left - box.left, y2 = r2.top + r2.height / 2 - box.top;
        const mx = (x1 + x2) / 2;
        return [{ a, b, x1, y1, x2, y2, d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` }];
      }));
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [edges]);

  if (!d) return <p className="muted">Loading map…</p>;
  const node = (id: string, kind: string) => ({
    'data-node': id,
    className: `node ${kind}${lit ? (lit.has(id) ? ' lit' : ' dim') : ''}`,
    tabIndex: 0,
    onMouseEnter: () => setHover(id), onMouseLeave: () => setHover(null),
    onFocus: () => setHover(id), onBlur: () => setHover(null),
  });
  return (
    <div className="rmap" ref={wrap}>
      <svg className="rmap-lines" aria-hidden="true">
        {lines.map((l) => {
          const cls = lit ? (lit.has(l.a) && lit.has(l.b) ? 'lit' : 'dim') : '';
          return (
            <g key={`${l.a}>${l.b}`} className={cls}>
              <path d={l.d} />
              <circle cx={l.x1} cy={l.y1} r={3} /><circle cx={l.x2} cy={l.y2} r={3} />
            </g>
          );
        })}
      </svg>
      <div>
        <div className="colh">VPC</div>
        <div {...node(vpcId, 'vpc')}><b>{vpcId}</b><small>Your virtual network</small></div>
      </div>
      <div>
        <div className="colh">Subnets ({d.subnets.length})</div>
        {d.subnets.map((s: any) => {
          const n = d.inst.filter((i: any) => i.SubnetId === s.SubnetId && i.State?.Name !== 'terminated').length;
          return (
            <div key={s.SubnetId} {...node(s.SubnetId, 'subnet')}>
              <b>{nameOf(s) || s.SubnetId}</b>
              <small>{s.CidrBlock} · {s.AvailabilityZone} · {isPublic(rtFor(s.SubnetId)) ? 'public' : 'private'}{n ? ` · ${n} instance${n > 1 ? 's' : ''}` : ''}</small>
              <small>→ {rtFor(s.SubnetId)?.RouteTableId}</small>
            </div>
          );
        })}
      </div>
      <div>
        <div className="colh">Route tables ({d.rts.length})</div>
        {d.rts.map((r: any) => (
          <div key={r.RouteTableId} {...node(r.RouteTableId, 'rtb')}>
            <b>{nameOf(r) || r.RouteTableId}</b>{r.Associations?.some((a: any) => a.Main) && <span className="badge">main</span>}
            {(r.Routes || []).map((x: any, i: number) => (
              <small key={i}>{x.DestinationCidrBlock || x.DestinationIpv6CidrBlock || x.DestinationPrefixListId} → {x.GatewayId || x.NatGatewayId || x.VpcPeeringConnectionId || x.InstanceId || x.NetworkInterfaceId || x.EgressOnlyInternetGatewayId || x.TransitGatewayId}</small>
            ))}
          </div>
        ))}
      </div>
      <div>
        <div className="colh">Network connections</div>
        {d.igws.map((g: any) => <div key={g.InternetGatewayId} {...node(g.InternetGatewayId, 'gw')}><b>{nameOf(g) || g.InternetGatewayId}</b><small>Internet gateway</small></div>)}
        {d.nats.map((g: any) => <div key={g.NatGatewayId} {...node(g.NatGatewayId, 'gw')}><b>{nameOf(g) || g.NatGatewayId}</b><small>NAT gateway · {g.SubnetId}</small></div>)}
        {d.eps.map((g: any) => <div key={g.VpcEndpointId} {...node(g.VpcEndpointId, 'gw')}><b>{g.VpcEndpointId}</b><small>{g.ServiceName}</small></div>)}
        {d.pcx.map((g: any) => {
          const other = g.RequesterVpcInfo?.VpcId === vpcId ? g.AccepterVpcInfo : g.RequesterVpcInfo;
          return (
            <div key={g.VpcPeeringConnectionId} {...node(g.VpcPeeringConnectionId, 'gw')}>
              <RLink to={`/vpc/peering?q=${g.VpcPeeringConnectionId}`}><b>{g.VpcPeeringConnectionId}</b></RLink>
              <small>Peering with {other?.VpcId} ({other?.CidrBlock})</small>
              <small><Status s={g.Status?.Code} /></small>
              {g.Status?.Code === 'pending-acceptance' && (
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn sm primary" onClick={() => respond(g.VpcPeeringConnectionId, true)}>Accept</button>
                  <button className="btn sm" onClick={() => respond(g.VpcPeeringConnectionId, false)}>Reject</button>
                </div>
              )}
            </div>
          );
        })}
        {!d.igws.length && !d.nats.length && !d.eps.length && !d.pcx.length && <p className="muted">None</p>}
      </div>
    </div>
  );
}

/* ---------------- Subnets ---------------- */

export function Subnets() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Subnets"
      multi
      load={async () => (await ec2('DescribeSubnets')).Subnets || []}
      rowKey={(s) => s.SubnetId}
      cols={[
        { h: 'Name', r: (s) => nameOf(s) || '-' },
        { h: 'Subnet ID', r: (s) => <Copy text={s.SubnetId} /> },
        { h: 'State', r: (s) => <Status s={s.State} /> },
        { h: 'VPC', r: (s) => vpcLink(s.VpcId) },
        { h: 'IPv4 CIDR', r: (s) => s.CidrBlock },
        { h: 'Available IPs', r: (s) => s.AvailableIpAddressCount },
        { h: 'Availability Zone', r: (s) => s.AvailabilityZone },
        { h: 'Auto-assign public IPv4', r: (s) => (s.MapPublicIpOnLaunch ? 'Yes' : 'No') },
      ]}
      create={{
        label: 'Create subnet',
        run: (reload) =>
          ui.form({
            title: 'Create subnet',
            fields: [
              { k: 'vpc', label: 'VPC ID', type: 'select', options: vpcOptions, required: true },
              { k: 'name', label: 'Subnet name', placeholder: 'my-subnet-01' },
              { k: 'az', label: 'Availability Zone', type: 'select', options: azOptions, help: 'No preference if empty' },
              { k: 'cidr', label: 'IPv4 subnet CIDR block', required: true, placeholder: '10.0.1.0/24', help: 'Must be inside the VPC CIDR and not overlap other subnets.' },
              { k: 'public', label: 'Enable auto-assign public IPv4 address', type: 'checkbox' },
            ],
            run: async (v) => {
              const r = await ec2('CreateSubnet', { VpcId: v.vpc, CidrBlock: v.cidr, AvailabilityZone: v.az || undefined, TagSpecifications: nameTags('subnet', v.name) });
              if (v.public) await ec2('ModifySubnetAttribute', { SubnetId: r.Subnet.SubnetId, MapPublicIpOnLaunch: { Value: true } });
            },
          }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Edit subnet settings',
          enabled: (s) => s.length === 1,
          run: ([s]) =>
            ui.form({
              title: `Edit subnet settings · ${s.SubnetId}`,
              submit: 'Save',
              fields: [{ k: 'pub', label: 'Enable auto-assign public IPv4 address', type: 'checkbox', def: s.MapPublicIpOnLaunch }],
              run: (v) => ec2('ModifySubnetAttribute', { SubnetId: s.SubnetId, MapPublicIpOnLaunch: { Value: v.pub } }),
            }).then((ok) => ok && 'Subnet settings saved'),
        },
        {
          label: 'Edit route table association',
          enabled: (s) => s.length === 1,
          run: async ([s]) => {
            const rts = (await ec2('DescribeRouteTables', { Filters: [{ Name: 'vpc-id', Values: [s.VpcId] }] })).RouteTables || [];
            const cur = rts.flatMap((r: any) => (r.Associations || []).filter((a: any) => a.SubnetId === s.SubnetId).map((a: any) => ({ ...a, rt: r.RouteTableId })))[0];
            return ui.form({
              title: `Edit route table association · ${s.SubnetId}`,
              submit: 'Save',
              fields: [{ k: 'rt', label: 'Route table ID', type: 'select', required: true, def: cur?.rt, options: rts.map((r: any) => ({ value: r.RouteTableId, label: `${r.RouteTableId}${nameOf(r) ? ` (${nameOf(r)})` : ''}${r.Associations?.some((a: any) => a.Main) ? ' · main' : ''}` })) }],
              run: async (v) => {
                if (cur) await ec2('ReplaceRouteTableAssociation', { AssociationId: cur.RouteTableAssociationId, RouteTableId: v.rt });
                else await ec2('AssociateRouteTable', { SubnetId: s.SubnetId, RouteTableId: v.rt });
              },
            }).then((ok) => ok && 'Route table association updated');
          },
        },
        {
          label: 'Edit network ACL association',
          enabled: (s) => s.length === 1,
          run: async ([s]) => {
            const acls = (await ec2('DescribeNetworkAcls', { Filters: [{ Name: 'vpc-id', Values: [s.VpcId] }] })).NetworkAcls || [];
            const cur = acls.flatMap((n: any) => (n.Associations || []).filter((a: any) => a.SubnetId === s.SubnetId).map((a: any) => ({ ...a, acl: n.NetworkAclId })))[0];
            return ui.form({
              title: `Edit network ACL association · ${s.SubnetId}`,
              submit: 'Save',
              fields: [{ k: 'acl', label: 'Network ACL ID', type: 'select', required: true, def: cur?.acl, options: acls.map((n: any) => ({ value: n.NetworkAclId, label: `${n.NetworkAclId}${n.IsDefault ? ' · default' : ''}` })) }],
              run: (v) => ec2('ReplaceNetworkAclAssociation', { AssociationId: cur.NetworkAclAssociationId, NetworkAclId: v.acl }),
            }).then((ok) => ok && 'Network ACL association updated');
          },
        },
        renameAction(ui, (s: any) => s.SubnetId),
        deleteAction(ui, 'Delete subnet', (s: any) => s.SubnetId, (s) => ec2('DeleteSubnet', { SubnetId: s.SubnetId })),
      ]}
      detailTitle={(s) => `${s.SubnetId}${nameOf(s) ? ` / ${nameOf(s)}` : ''}`}
      detail={(s) => <SubnetDetail s={s} />}
    />
  );
}

function SubnetDetail({ s }: { s: any }) {
  const [rt, setRt] = useState<any>(null);
  const [acl, setAcl] = useState<any>(null);
  useEffect(() => {
    ec2('DescribeRouteTables', { Filters: [{ Name: 'vpc-id', Values: [s.VpcId] }] }).then((r) => {
      const all = r.RouteTables || [];
      setRt(all.find((t: any) => t.Associations?.some((a: any) => a.SubnetId === s.SubnetId)) || all.find((t: any) => t.Associations?.some((a: any) => a.Main)));
    });
    ec2('DescribeNetworkAcls', { Filters: [{ Name: 'association.subnet-id', Values: [s.SubnetId] }] }).then((r) => setAcl(r.NetworkAcls?.[0]));
  }, [s.SubnetId, s.VpcId]);
  return (
    <Tabs tabs={[
      ['Details', <KV key="d" cols={4} items={[
        ['Subnet ID', <Copy text={s.SubnetId} />], ['State', <Status s={s.State} />], ['VPC', vpcLink(s.VpcId)], ['IPv4 CIDR', s.CidrBlock],
        ['Availability Zone', `${s.AvailabilityZone} (${s.AvailabilityZoneId || ''})`], ['Available IPv4 addresses', s.AvailableIpAddressCount],
        ['Auto-assign public IPv4', s.MapPublicIpOnLaunch ? 'Yes' : 'No'], ['Default subnet', s.DefaultForAz ? 'Yes' : 'No'],
        ['Route table', rt?.RouteTableId], ['Network ACL', acl?.NetworkAclId], ['Subnet ARN', s.SubnetArn],
      ]} />],
      ['Route table', rt ? <RoutesTable key="r" rt={rt} /> : <p className="muted">Loading…</p>],
      ['Network ACL', acl ? <AclEntriesInline key="a" acl={acl} /> : <p className="muted">Loading…</p>],
      ['Tags', tagsTable(s.Tags)],
    ]} />
  );
}

function AclEntriesInline({ acl }: { acl: any }) {
  return (
    <SimpleTable rows={[...(acl.Entries || [])].sort((a: any, b: any) => Number(a.Egress) - Number(b.Egress) || a.RuleNumber - b.RuleNumber)} cols={[
      ['Direction', (e: any) => (e.Egress ? 'Outbound' : 'Inbound')],
      ['Rule', (e: any) => (e.RuleNumber === 32767 ? '*' : e.RuleNumber)],
      ['Protocol', (e: any) => ({ '-1': 'All', '6': 'TCP', '17': 'UDP', '1': 'ICMP' } as any)[e.Protocol] || e.Protocol],
      ['Port range', (e: any) => (e.PortRange ? `${e.PortRange.From}-${e.PortRange.To}` : 'All')],
      ['CIDR', (e: any) => e.CidrBlock || e.Ipv6CidrBlock],
      ['Allow/Deny', (e: any) => <Status s={e.RuleAction === 'allow' ? 'available' : 'failed'} />],
    ]} />
  );
}

/* ---------------- Route tables ---------------- */

export const routeTarget = (r: any) =>
  r.GatewayId || r.NatGatewayId || r.VpcPeeringConnectionId || r.InstanceId || r.NetworkInterfaceId || r.EgressOnlyInternetGatewayId || r.TransitGatewayId || r.VpcEndpointId || '-';

export const RoutesTable = ({ rt }: { rt: any }) => (
  <SimpleTable rows={rt.Routes || []} cols={[
    ['Destination', (r: any) => r.DestinationCidrBlock || r.DestinationIpv6CidrBlock || r.DestinationPrefixListId],
    ['Target', (r: any) => routeTarget(r)],
    ['Status', (r: any) => <Status s={r.State} />],
    ['Origin', (r: any) => r.Origin],
  ]} />
);

const TARGET_TYPES: [string, string, (vpc: string) => Promise<{ value: string; label: string }[]>][] = [
  ['Internet Gateway', 'GatewayId', async (vpc) => ((await ec2('DescribeInternetGateways', { Filters: [{ Name: 'attachment.vpc-id', Values: [vpc] }] })).InternetGateways || []).map((g: any) => ({ value: g.InternetGatewayId, label: `${g.InternetGatewayId} ${nameOf(g)}` }))],
  ['NAT Gateway', 'NatGatewayId', async (vpc) => ((await ec2('DescribeNatGateways', { Filter: [{ Name: 'vpc-id', Values: [vpc] }] })).NatGateways || []).filter((n: any) => n.State !== 'deleted').map((g: any) => ({ value: g.NatGatewayId, label: `${g.NatGatewayId} ${nameOf(g)}` }))],
  ['Peering Connection', 'VpcPeeringConnectionId', async () => ((await ec2('DescribeVpcPeeringConnections')).VpcPeeringConnections || []).map((p: any) => ({ value: p.VpcPeeringConnectionId, label: `${p.VpcPeeringConnectionId} (${p.Status?.Code})` }))],
  ['Instance', 'InstanceId', async (vpc) => (await instancesFlat([{ Name: 'vpc-id', Values: [vpc] }])).filter((i: any) => i.State?.Name !== 'terminated').map((i: any) => ({ value: i.InstanceId, label: `${i.InstanceId} ${nameOf(i)}` }))],
  ['Network Interface', 'NetworkInterfaceId', async (vpc) => ((await ec2('DescribeNetworkInterfaces', { Filters: [{ Name: 'vpc-id', Values: [vpc] }] })).NetworkInterfaces || []).map((n: any) => ({ value: n.NetworkInterfaceId, label: `${n.NetworkInterfaceId} ${n.PrivateIpAddress}` }))],
  ['Egress Only Internet Gateway', 'EgressOnlyInternetGatewayId', async () => ((await ec2('DescribeEgressOnlyInternetGateways')).EgressOnlyInternetGateways || []).map((g: any) => ({ value: g.EgressOnlyInternetGatewayId, label: g.EgressOnlyInternetGatewayId }))],
  ['Network Firewall / VPC endpoint', 'VpcEndpointId', async (vpc) => {
    const endpoints = ((await ec2('DescribeVpcEndpoints', { Filters: [{ Name: 'vpc-id', Values: [vpc] }] })).VpcEndpoints || []).map((e: any) => ({ value: e.VpcEndpointId, label: `${e.VpcEndpointId} ${e.ServiceName}` }));
    // Each firewall has one endpoint per availability zone it's deployed in.
    const firewalls = await Promise.all(((await nfw('ListFirewalls', { VpcIds: [vpc] })).Firewalls || []).map((f: any) => nfw('DescribeFirewall', { FirewallArn: f.FirewallArn })));
    const fwEndpoints = firewalls.flatMap((f: any) => Object.entries(f.FirewallStatus?.SyncStates || {}).map(([az, st]: [string, any]) => ({ value: st.Attachment?.EndpointId, label: `${st.Attachment?.EndpointId} firewall ${f.Firewall?.FirewallName} (${az})` })));
    return [...fwEndpoints.filter((e) => e.value), ...endpoints];
  }],
];

type RouteRow = { dest: string; kind: string; target: string; orig?: any };

function EditRoutes({ rt, close }: { rt: any; close: (changed: boolean) => void }) {
  const ui = useUI();
  const toRow = (r: any): RouteRow => {
    const dest = r.DestinationCidrBlock || r.DestinationIpv6CidrBlock || '';
    // AWS reports a route to a firewall endpoint as a gateway id.
    if (r.GatewayId?.startsWith('vpce-')) return { dest, kind: 'VpcEndpointId', target: r.GatewayId, orig: r };
    const t = TARGET_TYPES.find(([, k]) => r[k]) || TARGET_TYPES[0];
    return { dest, kind: t[1], target: r[t[1]] || '', orig: r };
  };
  const [rows, setRows] = useState<RouteRow[]>((rt.Routes || []).map(toRow));
  const [opts, setOpts] = useState<Record<string, { value: string; label: string }[]>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    TARGET_TYPES.forEach(([, k, f]) => f(rt.VpcId).then((o) => setOpts((x) => ({ ...x, [k]: o }))).catch(() => {}));
  }, [rt.VpcId]);
  const isLocal = (r: RouteRow) => r.orig?.GatewayId === 'local';
  const upd = (i: number, p: Partial<RouteRow>) => setRows((rs) => rs.map((r, n) => (n === i ? { ...r, ...p } : r)));
  const destKey = (d: string) => (d.includes(':') ? 'DestinationIpv6CidrBlock' : 'DestinationCidrBlock');

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const keep = new Set(rows.filter((r) => r.orig).map((r) => r.orig));
      for (const o of rt.Routes || []) {
        if (o.GatewayId === 'local' || keep.has(o) || !(o.DestinationCidrBlock || o.DestinationIpv6CidrBlock)) continue;
        const d = o.DestinationCidrBlock || o.DestinationIpv6CidrBlock;
        await ec2('DeleteRoute', { RouteTableId: rt.RouteTableId, [destKey(d)]: d });
      }
      for (const r of rows) {
        if (isLocal(r)) continue;
        if (!r.dest || !r.target) throw new Error('Every route needs a destination and a target.');
        const input = { RouteTableId: rt.RouteTableId, [destKey(r.dest)]: r.dest, [r.kind]: r.target };
        if (!r.orig) await ec2('CreateRoute', input);
        else if (r.orig[r.kind] !== r.target || (r.orig.DestinationCidrBlock || r.orig.DestinationIpv6CidrBlock) !== r.dest) {
          const od = r.orig.DestinationCidrBlock || r.orig.DestinationIpv6CidrBlock;
          if (od !== r.dest) {
            await ec2('DeleteRoute', { RouteTableId: rt.RouteTableId, [destKey(od)]: od });
            await ec2('CreateRoute', input);
          } else await ec2('ReplaceRoute', input);
        }
      }
      ui.flash('success', `Routes updated for ${rt.RouteTableId}`);
      close(true);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <Modal wide title={`Edit routes · ${rt.RouteTableId}`} onClose={() => close(false)} footer={<>
      <button className="btn link" onClick={() => close(false)}>Cancel</button>
      <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
    </>}>
      <table className="tbl">
        <thead><tr><th>Destination</th><th>Target type</th><th>Target</th><th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td><input className="inp sm" disabled={isLocal(r)} value={r.dest} placeholder="0.0.0.0/0" onChange={(e) => upd(i, { dest: e.target.value })} /></td>
              <td>
                {isLocal(r) ? 'local' : (
                  <Select className="inp sm" value={r.kind} onChange={(e) => upd(i, { kind: e.target.value, target: '' })}>
                    {TARGET_TYPES.map(([l, k]) => <option key={k} value={k}>{l}</option>)}
                  </Select>
                )}
              </td>
              <td>
                {isLocal(r) ? 'local' : (
                  <Select className="inp sm" value={r.target} onChange={(e) => upd(i, { target: e.target.value })}>
                    <option value="">Choose…</option>
                    {(opts[r.kind] || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    {r.target && !(opts[r.kind] || []).some((o) => o.value === r.target) && <option value={r.target}>{r.target}</option>}
                  </Select>
                )}
              </td>
              <td>{!isLocal(r) && <button className="btn sm" onClick={() => setRows(rows.filter((_, n) => n !== i))}>Remove</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn sm" style={{ marginTop: 10 }} onClick={() => setRows([...rows, { dest: '', kind: 'GatewayId', target: '' }])}>Add route</button>
      {err && <Alert type="error">{err}</Alert>}
    </Modal>
  );
}

export function RouteTables() {
  const ui = useUI();
  const editRoutes = (rt: any, reload: () => void) => ui.modal((close) => <EditRoutes rt={rt} close={(c) => (close(), c && reload())} />);
  const editAssoc = (rt: any, reload: () => void) =>
    ui.form({
      title: `Edit subnet associations · ${rt.RouteTableId}`,
      submit: 'Save associations',
      intro: 'Subnets not explicitly associated with any route table use the main route table.',
      fields: [{ k: 'subnets', label: 'Subnets', type: 'multiselect', def: (rt.Associations || []).filter((a: any) => a.SubnetId).map((a: any) => a.SubnetId), options: subnetOptions(rt.VpcId) }],
      run: async (v) => {
        const all = (await ec2('DescribeRouteTables', { Filters: [{ Name: 'vpc-id', Values: [rt.VpcId] }] })).RouteTables || [];
        const mine = (rt.Associations || []).filter((a: any) => a.SubnetId);
        for (const a of mine) if (!v.subnets.includes(a.SubnetId)) await ec2('DisassociateRouteTable', { AssociationId: a.RouteTableAssociationId });
        for (const sid of v.subnets) {
          if (mine.some((a: any) => a.SubnetId === sid)) continue;
          const other = all.flatMap((t: any) => t.Associations || []).find((a: any) => a.SubnetId === sid);
          if (other) await ec2('ReplaceRouteTableAssociation', { AssociationId: other.RouteTableAssociationId, RouteTableId: rt.RouteTableId });
          else await ec2('AssociateRouteTable', { SubnetId: sid, RouteTableId: rt.RouteTableId });
        }
      },
    }).then((ok) => ok && reload());

  return (
    <ResourcePage<any>
      title="Route tables"
      load={async () => (await ec2('DescribeRouteTables')).RouteTables || []}
      rowKey={(r) => r.RouteTableId}
      cols={[
        { h: 'Name', r: (r) => nameOf(r) || '-' },
        { h: 'Route table ID', r: (r) => <Copy text={r.RouteTableId} /> },
        { h: 'Explicit subnet associations', r: (r) => (r.Associations || []).filter((a: any) => a.SubnetId).map((a: any) => a.SubnetId).join(', ') || '-' },
        { h: 'Main', r: (r) => (r.Associations?.some((a: any) => a.Main) ? 'Yes' : 'No') },
        { h: 'Routes', r: (r) => (r.Routes || []).length },
        { h: 'VPC', r: (r) => vpcLink(r.VpcId) },
      ]}
      create={{
        label: 'Create route table',
        run: (reload) =>
          ui.form({
            title: 'Create route table',
            fields: [
              { k: 'name', label: 'Name', placeholder: 'public-rt' },
              { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, required: true },
            ],
            run: (v) => ec2('CreateRouteTable', { VpcId: v.vpc, TagSpecifications: nameTags('route-table', v.name) }),
          }).then((ok) => ok && reload()),
      }}
      actions={[
        { label: 'Edit routes', enabled: (s) => s.length === 1, run: ([r], reload) => void editRoutes(r, reload) },
        { label: 'Edit subnet associations', enabled: (s) => s.length === 1, run: ([r], reload) => void editAssoc(r, reload) },
        {
          label: 'Set main route table',
          enabled: (s) => s.length === 1 && !s[0].Associations?.some((a: any) => a.Main),
          run: async ([r]) => {
            const all = (await ec2('DescribeRouteTables', { Filters: [{ Name: 'vpc-id', Values: [r.VpcId] }] })).RouteTables || [];
            const main = all.flatMap((t: any) => t.Associations || []).find((a: any) => a.Main);
            await ec2('ReplaceRouteTableAssociation', { AssociationId: main.RouteTableAssociationId, RouteTableId: r.RouteTableId });
            return `${r.RouteTableId} is now the main route table`;
          },
        },
        renameAction(ui, (r: any) => r.RouteTableId),
        deleteAction(ui, 'Delete route table', (r: any) => r.RouteTableId, (r) => ec2('DeleteRouteTable', { RouteTableId: r.RouteTableId })),
      ]}
      detailTitle={(r) => `${r.RouteTableId}${nameOf(r) ? ` / ${nameOf(r)}` : ''}`}
      detail={(r, reload) => (
        <Tabs tabs={[
          ['Routes', <Container key="r" title={`Routes (${(r.Routes || []).length})`} actions={<button className="btn" onClick={() => editRoutes(r, reload)}>Edit routes</button>}><RoutesTable rt={r} /></Container>],
          ['Subnet associations', <Container key="s" title="Explicit subnet associations" actions={<button className="btn" onClick={() => editAssoc(r, reload)}>Edit subnet associations</button>}>
            <SimpleTable rows={(r.Associations || []).filter((a: any) => a.SubnetId)} cols={[['Subnet ID', (a: any) => subnetLink(a.SubnetId)], ['Association ID', (a: any) => a.RouteTableAssociationId], ['State', (a: any) => <Status s={a.AssociationState?.State} />]]} empty="No explicit associations" />
          </Container>],
          ['Details', <KV key="d" items={[['Route table ID', <Copy text={r.RouteTableId} />], ['VPC', vpcLink(r.VpcId)], ['Main', r.Associations?.some((a: any) => a.Main) ? 'Yes' : 'No'], ['Owner ID', r.OwnerId]]} />],
          ['Tags', tagsTable(r.Tags)],
        ]} />
      )}
    />
  );
}

/* ---------------- Gateways ---------------- */

export function InternetGateways() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Internet gateways"
      load={async () => (await ec2('DescribeInternetGateways')).InternetGateways || []}
      rowKey={(g) => g.InternetGatewayId}
      cols={[
        { h: 'Name', r: (g) => nameOf(g) || '-' },
        { h: 'Internet gateway ID', r: (g) => <Copy text={g.InternetGatewayId} /> },
        { h: 'State', r: (g) => <Status s={g.Attachments?.[0]?.State === 'available' ? 'attached' : g.Attachments?.[0]?.State || 'detached'} /> },
        { h: 'VPC ID', r: (g) => vpcLink(g.Attachments?.[0]?.VpcId) },
      ]}
      create={{
        label: 'Create internet gateway',
        run: (reload) =>
          ui.form({
            title: 'Create internet gateway',
            intro: 'An internet gateway is a virtual router that connects a VPC to the internet. Attach it to a VPC after creating it.',
            fields: [{ k: 'name', label: 'Name tag', placeholder: 'my-igw' }],
            run: (v) => ec2('CreateInternetGateway', { TagSpecifications: nameTags('internet-gateway', v.name) }),
          }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Attach to VPC',
          enabled: (s) => s.length === 1 && !s[0].Attachments?.length,
          run: ([g]) =>
            ui.form({
              title: `Attach to VPC · ${g.InternetGatewayId}`,
              submit: 'Attach internet gateway',
              fields: [{ k: 'vpc', label: 'Available VPCs', type: 'select', required: true, options: async () => {
                const used = new Set(((await ec2('DescribeInternetGateways')).InternetGateways || []).flatMap((x: any) => (x.Attachments || []).map((a: any) => a.VpcId)));
                return (await vpcOptions()).filter((o) => !used.has(o.value));
              } }],
              run: (v) => ec2('AttachInternetGateway', { InternetGatewayId: g.InternetGatewayId, VpcId: v.vpc }),
            }).then((ok) => ok && 'Internet gateway attached'),
        },
        {
          label: 'Detach from VPC',
          enabled: (s) => s.length === 1 && !!s[0].Attachments?.length,
          run: async ([g]) => {
            if (!(await ui.confirm('Detach from VPC', <p>Detach <code>{g.InternetGatewayId}</code> from <code>{g.Attachments[0].VpcId}</code>? Resources in public subnets lose internet connectivity.</p>))) return;
            await ec2('DetachInternetGateway', { InternetGatewayId: g.InternetGatewayId, VpcId: g.Attachments[0].VpcId });
            return 'Internet gateway detached';
          },
        },
        renameAction(ui, (g: any) => g.InternetGatewayId),
        deleteAction(ui, 'Delete internet gateway', (g: any) => g.InternetGatewayId, (g) => ec2('DeleteInternetGateway', { InternetGatewayId: g.InternetGatewayId })),
      ]}
      detail={(g) => <Tabs tabs={[['Details', <KV key="d" items={[['ID', <Copy text={g.InternetGatewayId} />], ['State', g.Attachments?.[0]?.State || 'detached'], ['VPC ID', vpcLink(g.Attachments?.[0]?.VpcId)], ['Owner', g.OwnerId]]} />], ['Tags', tagsTable(g.Tags)]]} />}
    />
  );
}

export function EgressOnlyGateways() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Egress-only internet gateways"
      desc="Outbound-only IPv6 internet access for instances in your VPC."
      load={async () => (await ec2('DescribeEgressOnlyInternetGateways')).EgressOnlyInternetGateways || []}
      rowKey={(g) => g.EgressOnlyInternetGatewayId}
      cols={[
        { h: 'Name', r: (g) => nameOf(g) || '-' },
        { h: 'ID', r: (g) => <Copy text={g.EgressOnlyInternetGatewayId} /> },
        { h: 'State', r: (g) => <Status s={g.Attachments?.[0]?.State || 'detached'} /> },
        { h: 'VPC', r: (g) => vpcLink(g.Attachments?.[0]?.VpcId) },
      ]}
      create={{
        label: 'Create egress only internet gateway',
        run: (reload) => ui.form({
          title: 'Create egress only internet gateway',
          fields: [{ k: 'name', label: 'Name' }, { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, required: true }],
          run: (v) => ec2('CreateEgressOnlyInternetGateway', { VpcId: v.vpc, TagSpecifications: nameTags('egress-only-internet-gateway', v.name) }),
        }).then((ok) => ok && reload()),
      }}
      actions={[deleteAction(ui, 'Delete egress only internet gateway', (g: any) => g.EgressOnlyInternetGatewayId, (g) => ec2('DeleteEgressOnlyInternetGateway', { EgressOnlyInternetGatewayId: g.EgressOnlyInternetGatewayId }))]}
    />
  );
}

export function NatGateways() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="NAT gateways"
      load={async () => (await ec2('DescribeNatGateways')).NatGateways || []}
      rowKey={(n) => n.NatGatewayId}
      gone={(n) => ['deleting', 'deleted'].includes(n.State)}
      cols={[
        { h: 'Name', r: (n) => nameOf(n) || '-' },
        { h: 'NAT gateway ID', r: (n) => <Copy text={n.NatGatewayId} /> },
        { h: 'Connectivity type', r: (n) => n.ConnectivityType },
        { h: 'State', r: (n) => <Status s={n.State} /> },
        { h: 'Primary public IPv4', r: (n) => n.NatGatewayAddresses?.[0]?.PublicIp || '-' },
        { h: 'Primary private IPv4', r: (n) => n.NatGatewayAddresses?.[0]?.PrivateIp || '-' },
        { h: 'VPC', r: (n) => vpcLink(n.VpcId) },
        { h: 'Subnet', r: (n) => subnetLink(n.SubnetId) },
      ]}
      create={{
        label: 'Create NAT gateway',
        run: (reload) =>
          ui.form({
            title: 'Create NAT gateway',
            intro: 'Put public NAT gateways in a public subnet, then route 0.0.0.0/0 from private route tables to it.',
            fields: [
              { k: 'name', label: 'Name', placeholder: 'my-nat-01' },
              { k: 'subnet', label: 'Subnet', type: 'select', options: subnetOptions(), required: true },
              { k: 'type', label: 'Connectivity type', type: 'select', def: 'public', options: [{ value: 'public', label: 'Public' }, { value: 'private', label: 'Private' }] },
              {
                k: 'eip', label: 'Elastic IP allocation ID', type: 'select', options: eipOptions(true), show: (v) => v.type === 'public',
                help: 'Pick an unassociated Elastic IP, or leave empty and one is allocated for you on create.',
                emptyLabel: 'No free Elastic IPs: one will be allocated on create',
                action: {
                  label: 'Allocate Elastic IP',
                  run: async () => (await ec2('AllocateAddress', { Domain: 'vpc' })).AllocationId,
                },
              },
            ],
            run: async (v) => {
              let alloc = v.eip;
              if (v.type === 'public' && !alloc) alloc = (await ec2('AllocateAddress', { Domain: 'vpc', TagSpecifications: nameTags('elastic-ip', `${v.name || 'nat'}-eip`) })).AllocationId;
              await ec2('CreateNatGateway', { SubnetId: v.subnet, ConnectivityType: v.type, AllocationId: v.type === 'public' ? alloc : undefined, TagSpecifications: nameTags('natgateway', v.name) });
            },
          }).then((ok) => ok && reload()),
      }}
      actions={[
        renameAction(ui, (n: any) => n.NatGatewayId),
        deleteAction(ui, 'Delete NAT gateway', (n: any) => n.NatGatewayId, (n) => ec2('DeleteNatGateway', { NatGatewayId: n.NatGatewayId }), <p className="muted">The Elastic IP stays allocated, release it from Elastic IPs.</p>),
      ]}
      detail={(n) => <Tabs tabs={[
        ['Details', <KV key="d" cols={4} items={[['NAT gateway ID', <Copy text={n.NatGatewayId} />], ['State', <Status s={n.State} />], ['Connectivity', n.ConnectivityType], ['VPC', vpcLink(n.VpcId)], ['Subnet', subnetLink(n.SubnetId)], ['Created', new Date(n.CreateTime).toLocaleString()], ['Failure', n.FailureMessage]]} />],
        ['Secondary IPv4 addresses', <SimpleTable key="a" rows={n.NatGatewayAddresses || []} cols={[['Public IP', (a: any) => a.PublicIp], ['Private IP', (a: any) => a.PrivateIp], ['Allocation ID', (a: any) => a.AllocationId], ['Primary', (a: any) => (a.IsPrimary ? 'Yes' : 'No')]]} />],
        ['Tags', tagsTable(n.Tags)],
      ]} />}
    />
  );
}

/* ---------------- DHCP / prefix lists / endpoints / peering ---------------- */

export function DhcpOptions() {
  const ui = useUI();
  const val = (d: any, k: string) => (d.DhcpConfigurations || []).find((c: any) => c.Key === k)?.Values?.map((x: any) => x.Value).join(', ');
  return (
    <ResourcePage<any>
      title="DHCP option sets"
      load={async () => (await ec2('DescribeDhcpOptions')).DhcpOptions || []}
      rowKey={(d) => d.DhcpOptionsId}
      cols={[
        { h: 'Name', r: (d) => nameOf(d) || '-' },
        { h: 'DHCP option set ID', r: (d) => <Copy text={d.DhcpOptionsId} /> },
        { h: 'Domain name', r: (d) => val(d, 'domain-name') || '-' },
        { h: 'Domain name servers', r: (d) => val(d, 'domain-name-servers') || '-' },
        { h: 'NTP servers', r: (d) => val(d, 'ntp-servers') || '-' },
      ]}
      create={{
        label: 'Create DHCP option set',
        run: (reload) => ui.form({
          title: 'Create DHCP option set',
          fields: [
            { k: 'name', label: 'Name' },
            { k: 'domain', label: 'Domain name', placeholder: 'corp.internal' },
            { k: 'dns', label: 'Domain name servers', def: 'AmazonProvidedDNS', help: 'Comma separated' },
            { k: 'ntp', label: 'NTP servers', help: 'Comma separated' },
          ],
          run: (v) => {
            const conf = [['domain-name', v.domain], ['domain-name-servers', v.dns], ['ntp-servers', v.ntp]].filter(([, x]) => x).map(([Key, x]) => ({ Key, Values: String(x).split(',').map((s) => s.trim()) }));
            return ec2('CreateDhcpOptions', { DhcpConfigurations: conf, TagSpecifications: nameTags('dhcp-options', v.name) });
          },
        }).then((ok) => ok && reload()),
      }}
      actions={[deleteAction(ui, 'Delete DHCP option set', (d: any) => d.DhcpOptionsId, (d) => ec2('DeleteDhcpOptions', { DhcpOptionsId: d.DhcpOptionsId }))]}
    />
  );
}

export function PrefixLists() {
  return (
    <ResourcePage<any>
      title="Managed prefix lists"
      load={async () => (await ec2('DescribePrefixLists')).PrefixLists || []}
      rowKey={(p) => p.PrefixListId}
      cols={[
        { h: 'Prefix list ID', r: (p) => <Copy text={p.PrefixListId} /> },
        { h: 'Prefix list name', r: (p) => p.PrefixListName },
        { h: 'CIDRs', r: (p) => (p.Cidrs || []).join(', ') },
      ]}
    />
  );
}

export function Endpoints() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Endpoints"
      load={async () => (await ec2('DescribeVpcEndpoints')).VpcEndpoints || []}
      rowKey={(e) => e.VpcEndpointId}
      gone={(e) => ['deleting', 'deleted'].includes((e.State || '').toLowerCase())}
      cols={[
        { h: 'Name', r: (e) => nameOf(e) || '-' },
        { h: 'VPC endpoint ID', r: (e) => <Copy text={e.VpcEndpointId} /> },
        { h: 'Endpoint type', r: (e) => e.VpcEndpointType },
        { h: 'Status', r: (e) => <Status s={e.State} /> },
        { h: 'Service name', r: (e) => e.ServiceName },
        { h: 'VPC', r: (e) => vpcLink(e.VpcId) },
        { h: 'Route tables / Subnets', r: (e) => [...(e.RouteTableIds || []), ...(e.SubnetIds || [])].join(', ') || '-' },
      ]}
      create={{
        label: 'Create endpoint',
        run: (reload) =>
          ui.form({
            title: 'Create endpoint',
            intro: 'Gateway endpoints (S3, DynamoDB) add a route via a prefix list. Interface endpoints place ENIs in your subnets.',
            fields: [
              { k: 'name', label: 'Name tag' },
              { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, required: true },
              { k: 'type', label: 'Type', type: 'select', def: 'Gateway', options: [{ value: 'Gateway', label: 'Gateway' }, { value: 'Interface', label: 'Interface' }] },
              { k: 'svc', label: 'Service name', type: 'select', required: true, options: async () => {
                const r = await ec2('DescribeVpcEndpointServices').catch(() => ({ ServiceNames: [] }));
                const names: string[] = r.ServiceNames?.length ? r.ServiceNames : ['com.amazonaws.us-east-1.s3', 'com.amazonaws.us-east-1.dynamodb', 'com.amazonaws.us-east-1.sqs', 'com.amazonaws.us-east-1.ssm'];
                return names.map((n) => ({ value: n, label: n }));
              } },
              { k: 'rts', label: 'Route tables (Gateway)', help: 'Comma-separated route table IDs', show: (v) => v.type === 'Gateway' },
              { k: 'subnets', label: 'Subnets (Interface)', help: 'Comma-separated subnet IDs', show: (v) => v.type === 'Interface' },
            ],
            run: (v) => {
              const list = (s: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
              return ec2('CreateVpcEndpoint', {
                VpcId: v.vpc, ServiceName: v.svc, VpcEndpointType: v.type,
                RouteTableIds: v.type === 'Gateway' ? list(v.rts) : undefined,
                SubnetIds: v.type === 'Interface' ? list(v.subnets) : undefined,
                TagSpecifications: nameTags('vpc-endpoint', v.name),
              });
            },
          }).then((ok) => ok && reload()),
      }}
      actions={[deleteAction(ui, 'Delete VPC endpoints', (e: any) => e.VpcEndpointId, (e) => ec2('DeleteVpcEndpoints', { VpcEndpointIds: [e.VpcEndpointId] }))]}
    />
  );
}

export function Peering() {
  const ui = useUI();
  const info = (x: any) => `${x?.VpcId} (${x?.CidrBlock || ''})`;
  return (
    <ResourcePage<any>
      title="Peering connections"
      load={async () => (await ec2('DescribeVpcPeeringConnections')).VpcPeeringConnections || []}
      rowKey={(p) => p.VpcPeeringConnectionId}
      gone={(p) => ['deleted', 'deleting', 'rejected'].includes(p.Status?.Code)}
      cols={[
        { h: 'Name', r: (p) => nameOf(p) || '-' },
        { h: 'Peering connection ID', r: (p) => <Copy text={p.VpcPeeringConnectionId} /> },
        { h: 'Status', r: (p) => <Status s={p.Status?.Code} /> },
        { h: 'Requester VPC', r: (p) => info(p.RequesterVpcInfo) },
        { h: 'Accepter VPC', r: (p) => info(p.AccepterVpcInfo) },
      ]}
      create={{
        label: 'Create peering connection',
        run: (reload) =>
          ui.form({
            title: 'Create peering connection',
            intro: 'After the accepter accepts, add routes in both VPCs pointing at the peering connection. CIDRs must not overlap.',
            fields: [
              { k: 'name', label: 'Name' },
              { k: 'req', label: 'VPC ID (Requester)', type: 'select', options: vpcOptions, required: true },
              { k: 'acc', label: 'VPC ID (Accepter)', type: 'select', options: vpcOptions, required: true },
            ],
            run: (v) => ec2('CreateVpcPeeringConnection', { VpcId: v.req, PeerVpcId: v.acc, TagSpecifications: nameTags('vpc-peering-connection', v.name) }),
          }).then((ok) => ok && reload()),
      }}
      actions={[
        { label: 'Accept request', enabled: (s) => s.length === 1 && s[0].Status?.Code === 'pending-acceptance', run: async ([p]) => (await ec2('AcceptVpcPeeringConnection', { VpcPeeringConnectionId: p.VpcPeeringConnectionId }), 'Peering connection accepted') },
        { label: 'Reject request', enabled: (s) => s.length === 1 && s[0].Status?.Code === 'pending-acceptance', run: async ([p]) => (await ec2('RejectVpcPeeringConnection', { VpcPeeringConnectionId: p.VpcPeeringConnectionId }), 'Peering connection rejected') },
        renameAction(ui, (p: any) => p.VpcPeeringConnectionId),
        deleteAction(ui, 'Delete peering connection', (p: any) => p.VpcPeeringConnectionId, (p) => ec2('DeleteVpcPeeringConnection', { VpcPeeringConnectionId: p.VpcPeeringConnectionId })),
      ]}
      detail={(p, reload) => <Tabs tabs={[
        ['Details', (
          <div key="d">
            {p.Status?.Code === 'pending-acceptance' && (
              <Alert type="info">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span>This request is waiting for the accepter VPC ({p.AccepterVpcInfo?.VpcId}) to accept it.</span>
                  <span className="row">
                    <button className="btn sm primary" onClick={async () => { try { await ec2('AcceptVpcPeeringConnection', { VpcPeeringConnectionId: p.VpcPeeringConnectionId }); ui.flash('success', 'Peering connection accepted. Now add routes in both VPCs.'); reload(); } catch (e: any) { ui.flash('error', e.message); } }}>Accept request</button>
                    <button className="btn sm" onClick={async () => { try { await ec2('RejectVpcPeeringConnection', { VpcPeeringConnectionId: p.VpcPeeringConnectionId }); ui.flash('success', 'Peering connection rejected'); reload(); } catch (e: any) { ui.flash('error', e.message); } }}>Reject</button>
                  </span>
                </div>
              </Alert>
            )}
            {p.Status?.Code === 'active' && (
              <Alert type="info">
                Traffic only flows once both sides have a route through this connection:
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  <li>In <RLink to={`/vpc/route-tables?q=${p.RequesterVpcInfo?.VpcId}`}>{p.RequesterVpcInfo?.VpcId}</RLink> route tables, send <code>{p.AccepterVpcInfo?.CidrBlock}</code> to <code>{p.VpcPeeringConnectionId}</code></li>
                  <li>In <RLink to={`/vpc/route-tables?q=${p.AccepterVpcInfo?.VpcId}`}>{p.AccepterVpcInfo?.VpcId}</RLink> route tables, send <code>{p.RequesterVpcInfo?.CidrBlock}</code> to <code>{p.VpcPeeringConnectionId}</code></li>
                </ul>
              </Alert>
            )}
            <KV items={[['ID', <Copy text={p.VpcPeeringConnectionId} />], ['Status', <Status s={p.Status?.Code} />], ['Requester', info(p.RequesterVpcInfo)], ['Accepter', info(p.AccepterVpcInfo)], ['Expiration', p.ExpirationTime && new Date(p.ExpirationTime).toLocaleString()]]} />
          </div>
        )],
        ['Tags', tagsTable(p.Tags)],
      ]} />}
    />
  );
}
