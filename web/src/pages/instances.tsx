import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ec2, fmtBytes, getJson, instancesFlat, nameOf } from '../api';
import { ago, renameAction } from '../common';
import { sgOptions } from '../options';
import { Container, Copy, KV, Modal, ResourcePage, RLink, SimpleTable, Status, Tabs, tagsTable, useUI } from '../ui';

export function Instances() {
  const ui = useUI();
  const nav = useNavigate();
  const [allowed, setAllowed] = useState<string[]>([]);
  useEffect(() => void getJson('/api/meta').then((m) => setAllowed(m.allowedTypes)), []);

  const state = (op: string, verb: string, states: string[]) => ({
    label: `${verb} instance`,
    enabled: (s: any[]) => s.length > 0 && s.every((i) => states.includes(i.State?.Name)),
    run: async (sel: any[]) => {
      const ids = sel.map((i) => i.InstanceId);
      if (op === 'TerminateInstances' && !(await ui.confirm('Terminate instances?', <><p>Terminated instances and their root volumes are deleted.</p><ul>{ids.map((i) => <li key={i}><code>{i}</code></li>)}</ul></>, 'Terminate'))) return;
      await ec2(op, { InstanceIds: ids });
      return `${verb} requested for ${ids.join(', ')}`;
    },
  });

  return (
    <ResourcePage<any>
      title="Instances"
      multi
      poll={4000}
      load={async () => {
        const [insts, vpcs, subnets] = await Promise.all([instancesFlat(), ec2('DescribeVpcs'), ec2('DescribeSubnets')]);
        const vName = Object.fromEntries((vpcs.Vpcs || []).map((v: any) => [v.VpcId, nameOf(v)]));
        const sName = Object.fromEntries((subnets.Subnets || []).map((s: any) => [s.SubnetId, nameOf(s)]));
        return insts
          .map((i: any) => ({ ...i, _vpcName: vName[i.VpcId] || '', _subnetName: sName[i.SubnetId] || '' }))
          .sort((a: any, b: any) => +new Date(b.LaunchTime) - +new Date(a.LaunchTime));
      }}
      rowKey={(i) => i.InstanceId}
      facet={{ label: 'Instance state', of: (i) => i.State?.Name, values: ['running', 'pending', 'stopping', 'stopped'] }}
      gone={(i) => ['shutting-down', 'terminated'].includes(i.State?.Name)}
      cols={[
        { h: 'Name', r: (i) => nameOf(i) || '-' },
        { h: 'Instance ID', r: (i) => <Copy text={i.InstanceId} /> },
        { h: 'Instance state', r: (i) => <Status s={i.State?.Name} /> },
        { h: 'Instance type', r: (i) => i.InstanceType },
        { h: 'VPC', s: (i) => i._vpcName || i.VpcId || '', r: (i) => (i.VpcId ? <RLink to={`/vpc/vpcs?q=${i.VpcId}`}><span title={i.VpcId}>{i._vpcName || i.VpcId}</span></RLink> : '-') },
        { h: 'Subnet', s: (i) => i._subnetName || i.SubnetId || '', r: (i) => (i.SubnetId ? <RLink to={`/vpc/subnets?q=${i.SubnetId}`}><span title={i.SubnetId}>{i._subnetName || i.SubnetId}</span></RLink> : '-') },
        { h: 'Availability Zone', r: (i) => i.Placement?.AvailabilityZone },
        { h: 'Public IPv4', r: (i) => i.PublicIpAddress || '-' },
        { h: 'Private IPv4', r: (i) => i.PrivateIpAddress || '-' },
        { h: 'Security groups', r: (i) => (i.SecurityGroups || []).map((g: any) => g.GroupName).join(', ') },
        { h: 'Launch time', r: (i) => ago(i.LaunchTime) },
      ]}
      create={{ label: 'Launch instances', run: () => nav('/ec2/launch') }}
      actions={[
        { label: 'Connect', enabled: (s) => s.length === 1 && s[0].State?.Name === 'running', run: ([i]) => void nav(`/ec2/connect/${i.InstanceId}`) },
        { divider: true, label: '', run: () => {}, enabled: () => false },
        state('StopInstances', 'Stop', ['running']),
        state('StartInstances', 'Start', ['stopped']),
        state('RebootInstances', 'Reboot', ['running']),
        state('TerminateInstances', 'Terminate', ['running', 'stopped', 'pending', 'stopping']),
        { divider: true, label: '', run: () => {}, enabled: () => false },
        {
          label: 'Change security groups',
          enabled: (s) => s.length === 1 && s[0].State?.Name !== 'terminated',
          run: ([i]) => ui.form({
            title: `Change security groups · ${i.InstanceId}`,
            submit: 'Save',
            fields: [{ k: 'sgs', label: 'Security groups', type: 'multiselect', required: true, def: (i.SecurityGroups || []).map((g: any) => g.GroupId), options: sgOptions(i.VpcId) }],
            run: (v) => ec2('ModifyInstanceAttribute', { InstanceId: i.InstanceId, Groups: v.sgs }),
          }).then((ok) => ok && 'Security groups updated'),
        },
        {
          label: 'Change instance type',
          enabled: (s) => s.length === 1 && s[0].State?.Name === 'stopped',
          run: ([i]) => ui.form({
            title: `Change instance type · ${i.InstanceId}`,
            submit: 'Apply',
            intro: 'The instance must be stopped. Lab limit: t3.small (2 vCPU, 2 GiB) at most.',
            fields: [{ k: 't', label: 'New instance type', type: 'select', required: true, def: i.InstanceType, options: allowed.map((t) => ({ value: t, label: t })) }],
            run: (v) => ec2('ModifyInstanceAttribute', { InstanceId: i.InstanceId, InstanceType: { Value: v.t } }),
          }).then((ok) => ok && 'Instance type changed'),
        },
        {
          label: 'Create image (AMI)',
          enabled: (s) => s.length === 1 && ['running', 'stopped'].includes(s[0].State?.Name),
          run: ([i]) => ui.form({
            title: `Create image from ${i.InstanceId}`,
            fields: [{ k: 'name', label: 'Image name', required: true, def: `${nameOf(i) || i.InstanceId}-image` }, { k: 'desc', label: 'Description' }],
            run: (v) => ec2('CreateImage', { InstanceId: i.InstanceId, Name: v.name, Description: v.desc || undefined }),
          }).then((ok) => ok && 'Image creation started'),
        },
        {
          label: 'Get system log',
          enabled: (s) => s.length === 1,
          run: async ([i]) => {
            const text = await (await fetch(`/api/instance-logs/${i.InstanceId}`)).text();
            ui.modal((close) => <Modal wide title={`System log · ${i.InstanceId}`} onClose={close}><pre className="console">{text}</pre></Modal>);
          },
        },
        renameAction(ui, (i: any) => i.InstanceId),
      ]}
      detailTitle={(i) => `Instance: ${i.InstanceId}${nameOf(i) ? ` (${nameOf(i)})` : ''}`}
      detail={(i) => <InstanceDetail i={i} />}
    />
  );
}

function InstanceDetail({ i }: { i: any }) {
  return (
    <Tabs tabs={[
      ['Details', <KV key="d" cols={3} items={[
        ['Instance ID', <Copy text={i.InstanceId} />], ['Instance state', <Status s={i.State?.Name} />], ['Instance type', i.InstanceType],
        ['Public IPv4 address', i.PublicIpAddress], ['Private IPv4 address', i.PrivateIpAddress], ['Private IP DNS name', i.PrivateDnsName],
        ['Public IPv4 DNS', i.PublicDnsName], ['VPC ID', <RLink to={`/vpc/vpcs?q=${i.VpcId}`}>{i.VpcId}</RLink>], ['Subnet ID', <RLink to={`/vpc/subnets?q=${i.SubnetId}`}>{i.SubnetId}</RLink>],
        ['AMI ID', i.ImageId], ['Key pair name', i.KeyName], ['Platform', i.PlatformDetails || i.Platform || 'Linux/UNIX'],
        ['Launch time', new Date(i.LaunchTime).toLocaleString()], ['Architecture', i.Architecture], ['State reason', i.StateTransitionReason],
      ]} />],
      ['Security', <InstanceSecurity key="s" i={i} />],
      ['Networking', <SimpleTable key="n" rows={i.NetworkInterfaces || []} cols={[
        ['Interface ID', (n: any) => n.NetworkInterfaceId], ['Description', (n: any) => n.Description], ['Private IP', (n: any) => n.PrivateIpAddress],
        ['Public IP', (n: any) => n.Association?.PublicIp || '-'], ['Subnet', (n: any) => n.SubnetId], ['MAC', (n: any) => n.MacAddress],
        ['Source/dest check', (n: any) => String(n.SourceDestCheck)],
      ]} />],
      ['Storage', <SimpleTable key="v" rows={i.BlockDeviceMappings || []} cols={[
        ['Device name', (b: any) => b.DeviceName], ['Volume ID', (b: any) => <RLink to={`/ec2/volumes?q=${b.Ebs?.VolumeId}`}>{b.Ebs?.VolumeId}</RLink>],
        ['Attach status', (b: any) => <Status s={b.Ebs?.Status} />], ['Delete on termination', (b: any) => String(b.Ebs?.DeleteOnTermination)],
      ]} />],
      ['Monitoring', <Monitoring key="m" id={i.InstanceId} running={i.State?.Name === 'running'} />],
      ['Tags', tagsTable(i.Tags)],
    ]} />
  );
}

function InstanceSecurity({ i }: { i: any }) {
  const [sgs, setSgs] = useState<any[]>([]);
  useEffect(() => {
    const ids = (i.SecurityGroups || []).map((g: any) => g.GroupId);
    if (ids.length) ec2('DescribeSecurityGroups', { GroupIds: ids }).then((r) => setSgs(r.SecurityGroups || []));
  }, [i.InstanceId]);
  const flat = (perms: any[]) => perms.flatMap((p) => [
    ...(p.IpRanges || []).map((r: any) => ({ p, src: r.CidrIp })),
    ...(p.Ipv6Ranges || []).map((r: any) => ({ p, src: r.CidrIpv6 })),
    ...(p.UserIdGroupPairs || []).map((r: any) => ({ p, src: r.GroupId })),
  ]);
  const cols: [string, (x: any) => React.ReactNode][] = [
    ['Port range', (x) => (x.p.IpProtocol === '-1' ? 'All' : x.p.FromPort === x.p.ToPort ? x.p.FromPort : `${x.p.FromPort}-${x.p.ToPort}`)],
    ['Protocol', (x) => (x.p.IpProtocol === '-1' ? 'All' : x.p.IpProtocol)],
    ['Source / Destination', (x) => x.src],
    ['Security group', (x) => x.sg],
  ];
  return (
    <>
      <KV items={[['Security groups', (i.SecurityGroups || []).map((g: any) => <div key={g.GroupId}><RLink to={`/ec2/security-groups?q=${g.GroupId}`}>{g.GroupId}</RLink> ({g.GroupName})</div>)]]} />
      <h3 className="sub-h">Inbound rules</h3>
      <SimpleTable rows={sgs.flatMap((g) => flat(g.IpPermissions || []).map((x) => ({ ...x, sg: g.GroupName })))} cols={cols} empty="No inbound rules: all inbound traffic is denied" />
      <h3 className="sub-h">Outbound rules</h3>
      <SimpleTable rows={sgs.flatMap((g) => flat(g.IpPermissionsEgress || []).map((x) => ({ ...x, sg: g.GroupName })))} cols={cols} empty="No outbound rules: all outbound traffic is denied" />
    </>
  );
}

function Monitoring({ id, running }: { id: string; running: boolean }) {
  const [s, setS] = useState<any>(null);
  const hist = useRef<number[]>([]);
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const tick = async () => {
      const x = await getJson(`/api/instance-stats/${id}`).catch(() => null);
      if (!alive || !x) return;
      if (x.running) hist.current = [...hist.current.slice(-59), x.cpuPct];
      setS(x);
    };
    tick();
    const t = setInterval(tick, 2500);
    return () => { alive = false; clearInterval(t); };
  }, [id, running]);
  if (!running) return <p className="muted">Monitoring data is shown while the instance is running.</p>;
  if (!s) return <p className="muted">Collecting metrics…</p>;
  if (!s.running) return <p className="muted">Instance container not found.</p>;
  const memPct = s.memLimit ? (s.memUsed / s.memLimit) * 100 : 0;
  const h = hist.current;
  const max = Math.max(5, ...h);
  return (
    <div className="grid2">
      <Container title="CPU utilization (%)" desc="Live, sampled every 2.5 s from the instance container">
        <div style={{ fontSize: 28, fontWeight: 700 }}>{s.cpuPct.toFixed(1)}%</div>
        <svg viewBox="0 0 300 80" width="100%" height="90" preserveAspectRatio="none" style={{ marginTop: 8 }}>
          <polyline fill="none" stroke="var(--link)" strokeWidth="2" points={h.map((v, n) => `${(n / 59) * 300},${80 - (v / max) * 76}`).join(' ')} />
        </svg>
      </Container>
      <Container title="Memory utilization">
        <div style={{ fontSize: 28, fontWeight: 700 }}>{memPct.toFixed(1)}%</div>
        <div className="muted">{fmtBytes(s.memUsed)} of {fmtBytes(s.memLimit)}</div>
        <div className="meter"><div style={{ width: `${memPct}%` }} /></div>
      </Container>
      <Container title="Network in (bytes)"><div style={{ fontSize: 22, fontWeight: 700 }}>{fmtBytes(s.netRx)}</div></Container>
      <Container title="Network out (bytes)"><div style={{ fontSize: 22, fontWeight: 700 }}>{fmtBytes(s.netTx)}</div></Container>
    </div>
  );
}
