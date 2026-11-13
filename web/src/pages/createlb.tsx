import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ec2, elb, instancesFlat, nameOf } from '../api';
import { Container, MultiSelect, useUI, Alert, Select } from '../ui';

export function CreateLoadBalancer() {
  const ui = useUI();
  const nav = useNavigate();
  const [vpcs, setVpcs] = useState<any[]>([]);
  const [subnets, setSubnets] = useState<any[]>([]);
  const [sgs, setSgs] = useState<any[]>([]);
  const [tgs, setTgs] = useState<any[]>([]);
  const [insts, setInsts] = useState<any[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    type: 'application', name: '', scheme: 'internet-facing', vpc: '', subnets: [] as string[], sgs: [] as string[],
    proto: 'HTTP', port: '80', tgMode: 'new' as 'new' | 'existing', tg: '',
    tgName: '', tgPort: '80', hcPath: '/', targets: [] as string[],
  });
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  const isAlb = f.type === 'application';

  useEffect(() => void ec2('DescribeVpcs').then((r) => {
    const v = r.Vpcs || [];
    setVpcs(v);
    set({ vpc: (v.find((x: any) => !x.IsDefault) || v[0])?.VpcId || '' });
  }), []);
  useEffect(() => {
    if (!f.vpc) return;
    const flt = { Filters: [{ Name: 'vpc-id', Values: [f.vpc] }] };
    ec2('DescribeSubnets', flt).then((r) => setSubnets(r.Subnets || []));
    ec2('DescribeSecurityGroups', flt).then((r) => {
      setSgs(r.SecurityGroups || []);
      set({ sgs: (r.SecurityGroups || []).filter((g: any) => g.GroupName === 'default').map((g: any) => g.GroupId) });
    });
    elb('DescribeTargetGroups').then((r) => setTgs((r.TargetGroups || []).filter((t: any) => t.VpcId === f.vpc)));
    instancesFlat([...flt.Filters, { Name: 'instance-state-name', Values: ['running', 'stopped', 'pending'] }]).then(setInsts);
    set({ subnets: [], targets: [] });
  }, [f.vpc]);
  useEffect(() => {
    set({ proto: isAlb ? 'HTTP' : 'TCP' });
  }, [f.type]);

  const azs = new Set(subnets.filter((s) => f.subnets.includes(s.SubnetId)).map((s) => s.AvailabilityZone));

  const create = async () => {
    setBusy(true);
    setErr('');
    setLog([]);
    const step = (s: string) => setLog((l) => [...l, s]);
    try {
      if (!f.name) throw new Error('Load balancer name is required.');
      if (!f.subnets.length) throw new Error('Select at least one subnet.');
      if (isAlb && azs.size < 2) throw new Error('An Application Load Balancer needs subnets in at least two Availability Zones.');
      let tgArn = f.tg;
      if (f.tgMode === 'new') {
        step(`Creating target group ${f.tgName || `${f.name}-tg`}…`);
        const http = isAlb;
        const r = await elb('CreateTargetGroup', {
          Name: f.tgName || `${f.name}-tg`, TargetType: 'instance', Protocol: isAlb ? 'HTTP' : 'TCP', Port: Number(f.tgPort), VpcId: f.vpc,
          HealthCheckProtocol: http ? 'HTTP' : 'TCP', HealthCheckPath: http ? f.hcPath : undefined, HealthCheckIntervalSeconds: 10, HealthyThresholdCount: 2, UnhealthyThresholdCount: 2,
          Matcher: http ? { HttpCode: '200' } : undefined,
        });
        tgArn = r.TargetGroups[0].TargetGroupArn;
        if (f.targets.length) {
          step(`Registering ${f.targets.length} target(s)…`);
          await elb('RegisterTargets', { TargetGroupArn: tgArn, Targets: f.targets.map((Id) => ({ Id, Port: Number(f.tgPort) })) });
        }
      }
      if (!tgArn) throw new Error('Choose a target group for the default action.');
      step(`Creating ${isAlb ? 'Application' : 'Network'} Load Balancer ${f.name}…`);
      const lb = await elb('CreateLoadBalancer', { Name: f.name, Type: f.type, Scheme: f.scheme, Subnets: f.subnets, SecurityGroups: isAlb || f.sgs.length ? f.sgs : undefined, IpAddressType: 'ipv4' });
      const arn = lb.LoadBalancers[0].LoadBalancerArn;
      step(`Creating listener ${f.proto}:${f.port}…`);
      await elb('CreateListener', { LoadBalancerArn: arn, Protocol: f.proto, Port: Number(f.port), DefaultActions: [{ Type: 'forward', TargetGroupArn: tgArn }] });
      ui.flash('success', `Load balancer ${f.name} created. Its HAProxy node starts within a few seconds.`);
      nav('/ec2/load-balancers');
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head"><div><h1>Create load balancer</h1></div></div>
      <Container title="Load balancer types">
        <div className="cards">
          <button className={`card-opt ${isAlb ? 'on' : ''}`} onClick={() => set({ type: 'application' })}><b>Application Load Balancer</b><small>HTTP/HTTPS, layer 7. Path and host routing, fixed responses, redirects.</small></button>
          <button className={`card-opt ${!isAlb ? 'on' : ''}`} onClick={() => set({ type: 'network' })}><b>Network Load Balancer</b><small>TCP/TLS/UDP, layer 4. Ultra-low latency, static IPs.</small></button>
        </div>
      </Container>
      <Container title="Basic configuration">
        <div className="grid2">
          <label className="field"><span>Load balancer name</span><input value={f.name} placeholder="my-alb" onChange={(e) => set({ name: e.target.value })} /></label>
          <label className="field"><span>Scheme</span>
            <Select value={f.scheme} onChange={(e) => set({ scheme: e.target.value })}><option value="internet-facing">Internet-facing</option><option value="internal">Internal</option></Select>
          </label>
        </div>
      </Container>
      <Container title="Network mapping" desc={isAlb ? 'Select at least two Availability Zones and one subnet per zone.' : 'Select at least one Availability Zone and one subnet per zone.'}>
        <label className="field"><span>VPC</span>
          <Select value={f.vpc} onChange={(e) => set({ vpc: e.target.value })}>{vpcs.map((v) => <option key={v.VpcId} value={v.VpcId} data-desc={[nameOf(v) && v.VpcId, v.CidrBlock, v.IsDefault && 'default'].filter(Boolean).join(' · ')}>{nameOf(v) || v.VpcId}</option>)}</Select>
        </label>
        <div className="field"><span>Mappings ({azs.size} AZ selected)</span>
          <MultiSelect options={subnets.map((s) => ({ value: s.SubnetId, label: `${s.AvailabilityZone} · ${s.SubnetId} ${nameOf(s) && `(${nameOf(s)})`} ${s.CidrBlock}` }))} value={f.subnets} onChange={(v) => set({ subnets: v })} />
        </div>
      </Container>
      {isAlb && (
        <Container title="Security groups">
          <MultiSelect options={sgs.map((g) => ({ value: g.GroupId, label: `${g.GroupName} (${g.GroupId})` }))} value={f.sgs} onChange={(v) => set({ sgs: v })} />
        </Container>
      )}
      <Container title="Listeners and routing">
        <div className="grid2">
          <label className="field"><span>Protocol</span>
            <Select value={f.proto} onChange={(e) => set({ proto: e.target.value })}>{(isAlb ? ['HTTP', 'HTTPS'] : ['TCP', 'TLS', 'UDP']).map((p) => <option key={p}>{p}</option>)}</Select>
          </label>
          <label className="field"><span>Port</span><input type="number" value={f.port} onChange={(e) => set({ port: e.target.value })} /></label>
        </div>
        <div className="field"><span>Default action: forward to</span>
          <div className="row">
            <label className="check"><input type="radio" checked={f.tgMode === 'new'} onChange={() => set({ tgMode: 'new' })} /> Create a new target group</label>
            <label className="check"><input type="radio" checked={f.tgMode === 'existing'} onChange={() => set({ tgMode: 'existing' })} /> Use an existing target group</label>
          </div>
        </div>
        {f.tgMode === 'existing' ? (
          <Select className="inp" value={f.tg} onChange={(e) => set({ tg: e.target.value })}>
            <option value="">Choose…</option>
            {tgs.map((t) => <option key={t.TargetGroupArn} value={t.TargetGroupArn} data-desc={`${t.Protocol}:${t.Port} · ${t.TargetType}`}>{t.TargetGroupName}</option>)}
          </Select>
        ) : (
          <>
            <div className="grid3">
              <label className="field"><span>Target group name</span><input value={f.tgName} placeholder={`${f.name || 'my-lb'}-tg`} onChange={(e) => set({ tgName: e.target.value })} /></label>
              <label className="field"><span>Target port</span><input type="number" value={f.tgPort} onChange={(e) => set({ tgPort: e.target.value })} /></label>
              {isAlb && <label className="field"><span>Health check path</span><input value={f.hcPath} onChange={(e) => set({ hcPath: e.target.value })} /></label>}
            </div>
            <div className="field"><span>Register instances</span>
              <MultiSelect options={insts.map((i) => ({ value: i.InstanceId, label: `${i.InstanceId} ${nameOf(i) && `(${nameOf(i)})`} · ${i.PrivateIpAddress} · ${i.State?.Name}` }))} value={f.targets} onChange={(v) => set({ targets: v })} />
            </div>
          </>
        )}
      </Container>
      {log.length > 0 && <Alert type="info">{log.map((l) => <div key={l}>{l}</div>)}</Alert>}
      {err && <Alert type="error">{err}</Alert>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn link" onClick={() => nav('/ec2/load-balancers')}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create load balancer'}</button>
      </div>
    </div>
  );
}
